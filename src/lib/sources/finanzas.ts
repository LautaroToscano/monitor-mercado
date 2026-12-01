import { memo } from '../cache';
import type { BymaFicha } from './byma';

/**
 * Resultados de licitación de la Secretaría de Finanzas.
 *
 * Existe por un agujero concreto: cuando el Tesoro emite una letra nueva,
 * BYMA publica su ficha técnica pero a veces deja el campo `interes` sin el
 * porcentaje ("Pagarán una tasa efectiva mensual capitalizable mensualmente
 * hasta el vencimiento"). Sin esa TEM no hay pago al vencimiento y por lo
 * tanto no hay rendimiento: la letra queda fuera de la curva aunque esté
 * operando con volumen.
 *
 * La tasa sí está publicada, en la tabla de resultados de la licitación que
 * la adjudicó. Este módulo la va a buscar ahí.
 *
 * Es scraping de HTML, con todo lo que eso implica: si el sitio cambia de
 * forma, deja de encontrar. Por eso el modo de falla es devolver null y que
 * el instrumento siga saliendo con el warning de siempre — nunca inventar un
 * número ni voltear el request. Y por eso también hay una verificación
 * aritmética antes de aceptar el dato (ver `coherente`): que la página traiga
 * TEM y TIREA en la misma fila permite comprobar que lo que se leyó es lo que
 * se cree que es, en vez de confiar en el parseo.
 */

const BASE = 'https://www.argentina.gob.ar';
const LISTADO = `${BASE}/economia/finanzas/noticias`;
const USER_AGENT = 'monitor-mercado/1.0 (+https://github.com/LautaroToscano/monitor-mercado)';

const REQUEST_TIMEOUT_MS = 6_000;

/**
 * Páginas del listado que se recorren y resultados que se abren.
 *
 * Alcanza con mirar lo reciente: esto corre cuando aparece una letra nueva, y
 * una letra nueva empieza a cotizar días después de su licitación. Buscar más
 * atrás sería pedirle al sitio decenas de páginas para encontrar algo que
 * está siempre arriba de todo.
 */
const MAX_PAGINAS = 2;
const MAX_RESULTADOS = 4;

/** Una tasa adjudicada no cambia nunca; un "no está" puede ser cuestión de horas. */
const TTL_HALLADO_MS = 24 * 60 * 60_000;
const TTL_NO_HALLADO_MS = 30 * 60_000;

/** Rango mensual plausible, el mismo criterio que se usa con la ficha de BYMA. */
const RANGO_MENSUAL = { min: 0.001, max: 0.15 };

/**
 * Tolerancia al comparar la TIREA declarada contra la que implica la TEM.
 * La página redondea a dos decimales, así que la diferencia esperada es de
 * centésimas; 0,10 pp deja margen de sobra sin dejar pasar una fila ajena.
 */
const TOLERANCIA_TIREA = 0.001;

const MESES: Record<string, number> = {
  ENERO: 1,
  FEBRERO: 2,
  MARZO: 3,
  ABRIL: 4,
  MAYO: 5,
  JUNIO: 6,
  JULIO: 7,
  AGOSTO: 8,
  SEPTIEMBRE: 9,
  OCTUBRE: 10,
  NOVIEMBRE: 11,
  DICIEMBRE: 12,
};

const TTL_HTML_MS = 10 * 60_000;

/**
 * Se cachea por URL, no por búsqueda: si en una misma licitación entran dos
 * especies nuevas, el listado y la página de resultados se piden una sola vez
 * para las dos.
 */
function traerHtml(url: string, signal?: AbortSignal): Promise<string> {
  return memo(`html:${url}`, TTL_HTML_MS, () => pedirHtml(url, signal));
}

async function pedirHtml(url: string, signal?: AbortSignal): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
      : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Finanzas respondió ${res.status} en ${url}`);
  return res.text();
}

function sinEtiquetas(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Las tablas del documento, cada una como sus filas ya sin marcado. */
function tablas(html: string): string[][][] {
  const limpio = html.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  return (limpio.match(/<table[\s\S]*?<\/table>/gi) ?? []).map((tabla) =>
    (tabla.match(/<tr[\s\S]*?<\/tr>/gi) ?? [])
      .map((fila) => [...fila.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => sinEtiquetas(c[1])))
      .filter((celdas) => celdas.length > 0),
  );
}

/** Filas de todas las tablas del documento, ya sin marcado. */
function filas(html: string): string[][] {
  return tablas(html).flat();
}

/**
 * Fecha de vencimiento escrita en la denominación del instrumento, que es
 * como la tabla identifica a las emisiones nuevas: todavía no traen ticker.
 * "…CON VENCIMIENTO 29 DE ENERO DE 2027" da '2027-01-29'.
 */
function vencimientoDeLaDenominacion(texto: string): string | null {
  const m = /VENCIMIENTO\s+(\d{1,2})\s+DE\s+([A-ZÁÉÍÓÚÑ]+)\s+DE\s+(\d{4})/i.exec(
    texto.toUpperCase(),
  );
  if (!m) return null;
  const mes = MESES[m[2]];
  if (!mes) return null;
  return `${m[3]}-${String(mes).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/** "2,25% (**)" da 0.0225. Devuelve null si la celda no es un porcentaje. */
function porcentaje(celda: string): number | null {
  const m = /(-?\d+(?:[.,]\d+)?)\s*%/.exec(celda);
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  return Number.isFinite(n) ? n / 100 : null;
}

/**
 * ¿La TEM leída explica la TIREA de la misma fila?
 *
 * Es el control que hace confiable a todo lo demás. Si se leyó la columna
 * equivocada, si la fila era de otro instrumento o si el sitio reordenó las
 * columnas, los dos números no van a cerrar y el dato se descarta.
 */
function coherente(tem: number, tirea: number): boolean {
  return Math.abs((1 + tem) ** 12 - 1 - tirea) <= TOLERANCIA_TIREA;
}

/**
 * Busca en una página de resultados la TEM adjudicada a la letra o bono
 * capitalizable en pesos que vence en la fecha dada.
 *
 * Sólo sirve para emisiones nuevas, y es justo lo que hace falta: en una
 * reapertura la columna de corte trae un precio, no una tasa, pero una
 * reapertura ya existe en la referencia con la TEM de su emisión original.
 */
function buscarEnResultado(html: string, vencimiento: string): number | null {
  for (const celdas of filas(html)) {
    if (celdas.length < 3) continue;
    const denominacion = celdas[0].toUpperCase();
    if (!denominacion.includes('CAPITALIZABLE EN PESOS')) continue;
    if (vencimientoDeLaDenominacion(denominacion) !== vencimiento) continue;

    // La TEM y la TIREA son celdas contiguas; en vez de fijar índices —que el
    // sitio puede correr— se prueba cada par consecutivo y se acepta el que
    // cierre aritméticamente.
    for (let i = 1; i < celdas.length - 1; i += 1) {
      const tem = porcentaje(celdas[i]);
      const tirea = porcentaje(celdas[i + 1]);
      if (tem === null || tirea === null) continue;
      if (tem < RANGO_MENSUAL.min || tem > RANGO_MENSUAL.max) continue;
      if (coherente(tem, tirea)) return tem;
    }
  }
  return null;
}

/** Novedades que son un resultado de licitación por efectivo, las más nuevas primero. */
function resultadosRecientes(html: string): string[] {
  const slugs = [...html.matchAll(/href="(\/noticias\/[^"?#]+)"/g)].map((m) => m[1]);
  return [...new Set(slugs)].filter(
    (s) =>
      s.includes('/resultado-de-la-licitacion') &&
      // Las conversiones y las segundas vueltas no adjudican emisiones nuevas.
      !s.includes('conversion') &&
      !s.includes('segunda-vuelta'),
  );
}

async function buscar(vencimiento: string, signal?: AbortSignal): Promise<number | null> {
  const candidatos: string[] = [];
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina += 1) {
    const url = pagina === 0 ? LISTADO : `${LISTADO}?page=${pagina}`;
    for (const slug of resultadosRecientes(await traerHtml(url, signal))) {
      if (!candidatos.includes(slug)) candidatos.push(slug);
    }
    if (candidatos.length >= MAX_RESULTADOS) break;
  }

  for (const slug of candidatos.slice(0, MAX_RESULTADOS)) {
    const tem = buscarEnResultado(await traerHtml(`${BASE}${slug}`, signal), vencimiento);
    if (tem !== null) return tem;
  }
  return null;
}

/**
 * TEM de emisión adjudicada en licitación para el instrumento que vence en la
 * fecha dada, o null si no se pudo establecer con certeza.
 *
 * Nunca lanza: que la fuente oficial esté caída o haya cambiado de forma no
 * puede voltear la respuesta del endpoint, sólo dejar al instrumento en la
 * lista de los que hay que resolver a mano.
 */
export async function temDeLicitacion(
  vencimiento: string,
  signal?: AbortSignal,
): Promise<number | null> {
  try {
    return await memo(
      `licitacion:${vencimiento}`,
      TTL_HALLADO_MS,
      () => buscar(vencimiento, signal),
      TTL_NO_HALLADO_MS,
    );
  } catch {
    return null;
  }
}

// ─── Emisiones nuevas: la ficha que BYMA todavía no publicó ──────────────

/**
 * Una letra recién licitada opera desde el día de emisión, pero BYMA tarda
 * días en publicar su ficha técnica, y sin ficha el descubrimiento no sabía
 * de qué curva era: la ignoraba sin avisar. S16F7, S16L7, D12M7 y M10Y7
 * (emitidas el 30/11/2026) operaron con volumen y no salían en ninguna curva.
 *
 * Finanzas publica todo lo que hace falta, en dos páginas:
 *  - el resultado de la licitación trae el ticker junto a la denominación:
 *    "LETRA … CON VENCIMIENTO 16 DE FEBRERO DE 2027 (S16F7 - nueva)";
 *  - el llamado trae la fecha de emisión de cada instrumento.
 * Con eso se arma una ficha equivalente y la clasifican las mismas reglas
 * que a una ficha de BYMA. La TEM de una letra de tasa fija sigue saliendo
 * de `temDeLicitacion`, con su control aritmético.
 */
export interface EmisionNueva {
  /**
   * Ticker, si el resultado lo escribe. Algunos sólo dicen "(nueva)": M30A7
   * en la licitación del 11/11/2026. Ver `deducirEmision`.
   */
  symbol: string | null;
  /** Denominación como la escribe la norma, sin el paréntesis del ticker. */
  denominacion: string;
  vencimiento: string;
  /** Fecha de emisión según el llamado. Null si no se pudo establecer. */
  emision: string | null;
  /** Día del resultado de la licitación. */
  licitacion: string;
  /** URL del resultado. */
  fuenteResultado: string;
  /** Margen de corte sobre TAMAR, si el resultado lo trae (0,04 = 4,00%). */
  margen: number | null;
  /** Llamado de la licitación, si se encontró: dirección, fecha y la tabla del instrumento. */
  llamado: { url: string; fecha: string; detalle: string[][] } | null;
}

/** Una página de Finanzas ya traída. */
export interface Pagina {
  url: string;
  html: string;
}

/** Resultados y llamados que se abren: los de las últimas dos o tres licitaciones. */
const MAX_PAGINAS_EMISIONES = 6;

/** Letra del mes en los tickers del Tesoro: S16F7 vence el 16 de febrero de 2027. */
const LETRA_MES = 'EFMAYJLGSOND';

/** "26 de noviembre de 2026" da '2026-11-26'. La primera fecha escrita del texto. */
export function fechaEscrita(texto: string): string | null {
  const m = /(\d{1,2})\s+de\s+([a-záéíóúñ]+)\s+de\s+(\d{4})/i.exec(texto);
  if (!m) return null;
  const mes = MESES[m[2].toUpperCase()];
  if (!mes) return null;
  return `${m[3]}-${String(mes).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

function sinCodigo(html: string): string {
  return html.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
}

/** Fecha de publicación de una novedad: la primera fecha escrita del artículo. */
function fechaDePublicacion(html: string): string | null {
  const articulo = /<article[\s\S]*?<\/article>/i.exec(html)?.[0] ?? html;
  return fechaEscrita(sinEtiquetas(sinCodigo(articulo)));
}

/**
 * ¿El ticker dice el mismo vencimiento que la denominación? Sólo para los que
 * siguen el patrón letra-día-mes-año (S16F7, D12M7, M10Y7); los demás (TZX28,
 * TMVE8) no se pueden comprobar así y pasan. Es un control contra una fila
 * mal leída: si no cierra, la emisión se descarta.
 */
export function tickerCoincideConVencimiento(symbol: string, vencimiento: string): boolean {
  const m = /^[A-Z](\d{2})([A-Z])(\d)$/.exec(symbol);
  if (!m) return true;
  const [anio, mes, dia] = vencimiento.split('-');
  return m[1] === dia && LETRA_MES[Number(mes) - 1] === m[2] && anio.endsWith(m[3]);
}

type NuevaEnResultado = Pick<EmisionNueva, 'symbol' | 'denominacion' | 'vencimiento' | 'margen'>;

/**
 * Las filas "(TICKER - nueva)" de una página de resultados. El margen de una
 * TAMAR sale de la columna cuyo encabezado dice "Margen", no de una posición
 * fija.
 */
export function nuevasEnResultado(html: string): NuevaEnResultado[] {
  const salida: NuevaEnResultado[] = [];
  for (const tabla of tablas(html)) {
    const columnaMargen = tabla.find((f) => f.some((c) => /^margen/i.test(c)))?.findIndex((c) => /^margen/i.test(c)) ?? -1;
    for (const celdas of tabla) {
      const m = /\(\s*(?:([A-Z0-9]{4,6})\s*[-–—]\s*)?nueva\s*\)/i.exec(celdas[0] ?? '');
      if (!m) continue;
      const denominacion = celdas[0].slice(0, m.index).replace(/[\s;.,]+$/, '').trim().toUpperCase();
      const vencimiento = vencimientoDeLaDenominacion(denominacion);
      const symbol = m[1]?.toUpperCase() ?? null;
      if (!vencimiento || (symbol && !tickerCoincideConVencimiento(symbol, vencimiento))) continue;
      const margen = columnaMargen > 0 ? porcentaje(celdas[columnaMargen] ?? '') : null;
      if (!salida.some((s) => s.denominacion === denominacion)) salida.push({ symbol, denominacion, vencimiento, margen });
    }
  }
  return salida;
}

/** Para comparar denominaciones: sólo letras y números, sin tildes. */
function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Lo que dice un llamado: qué ofrece como nuevo y con qué fecha de emisión.
 * Cada instrumento tiene su tabla con "Fecha de emisión" seguida de "Fecha de
 * vencimiento"; si falta, vale la fecha de liquidación, que es la misma para
 * todo lo licitado ese día.
 */
export function leerLlamado(html: string): {
  texto: string;
  emisionPorVencimiento: Map<string, string>;
  /** La tabla de condiciones de cada instrumento, por vencimiento. */
  detallePorVencimiento: Map<string, string[][]>;
  liquidacion: string | null;
} {
  const emisionPorVencimiento = new Map<string, string>();
  const detallePorVencimiento = new Map<string, string[][]>();
  let liquidacion: string | null = null;
  for (const tabla of tablas(html)) {
    let emision: string | null = null;
    for (const [rotulo = '', valor = ''] of tabla) {
      if (/^fecha de emisi[oó]n$/i.test(rotulo)) emision = fechaEscrita(valor);
      else if (/^fecha de vencimiento$/i.test(rotulo)) {
        const vencimiento = fechaEscrita(valor);
        if (vencimiento && !detallePorVencimiento.has(vencimiento)) detallePorVencimiento.set(vencimiento, tabla);
        if (emision && vencimiento) emisionPorVencimiento.set(vencimiento, emision);
        emision = null;
      } else if (/^fecha de liquidaci[oó]n$/i.test(rotulo)) liquidacion ??= fechaEscrita(valor);
    }
  }
  const texto = sinEtiquetas(sinCodigo(html));
  liquidacion ??= fechaEscrita(/liquidaci[oó]n de todas las ofertas[^.]*/i.exec(texto)?.[0] ?? '');
  return { texto: normalizar(texto), emisionPorVencimiento, detallePorVencimiento, liquidacion };
}

/** Días corridos entre dos fechas ISO. */
function diasEntre(desde: string, hasta: string): number {
  return Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000);
}

/**
 * Cruza resultados con llamados. Separado de la red para poder probarlo con
 * páginas guardadas: recibe el HTML de los resultados y de los llamados, los
 * dos del más nuevo al más viejo.
 */
export function cruzarEmisiones(paginasResultado: readonly Pagina[], paginasLlamado: readonly Pagina[]): EmisionNueva[] {
  const llamados = paginasLlamado
    .filter((p) => p.html)
    .map((p) => ({ url: p.url, fecha: fechaDePublicacion(p.html), ...leerLlamado(p.html) }));

  const salida: EmisionNueva[] = [];
  for (const { url, html } of paginasResultado) {
    const licitacion = html ? fechaDePublicacion(html) : null;
    if (!licitacion) continue;
    for (const nueva of nuevasEnResultado(html)) {
      if (salida.some((s) => s.denominacion === nueva.denominacion)) continue;
      // El llamado de esa licitación: publicado antes del resultado y que
      // ofrezca este mismo instrumento como nuevo. Vienen del más nuevo al
      // más viejo, así que el primero que calza es el suyo.
      const llamado = llamados.find(
        (l) => l.fecha !== null && l.fecha <= licitacion && l.texto.includes(`${normalizar(nueva.denominacion)}NUEVA`),
      );
      let emision = llamado ? (llamado.emisionPorVencimiento.get(nueva.vencimiento) ?? llamado.liquidacion) : null;
      // Una licitación liquida a los pocos días. Fuera de eso es una lectura
      // equivocada, y se prefiere no tener la fecha.
      if (emision !== null) {
        const dias = diasEntre(licitacion, emision);
        if (dias < 0 || dias > 10) emision = null;
      }
      salida.push({
        ...nueva,
        emision,
        licitacion,
        fuenteResultado: url,
        llamado: llamado?.fecha
          ? { url: llamado.url, fecha: llamado.fecha, detalle: llamado.detallePorVencimiento.get(nueva.vencimiento) ?? [] }
          : null,
      });
    }
  }
  return salida;
}

async function buscarEmisionesNuevas(): Promise<EmisionNueva[]> {
  const slugs: string[] = [];
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina += 1) {
    const url = pagina === 0 ? LISTADO : `${LISTADO}?page=${pagina}`;
    for (const m of (await traerHtml(url)).matchAll(/href="(\/noticias\/[^"?#]+)"/g)) {
      if (!slugs.includes(m[1])) slugs.push(m[1]);
    }
  }
  // Las conversiones también emiten letras nuevas (D29E7 salió así); las
  // segundas vueltas no.
  const resultados = slugs
    .filter((s) => s.includes('/resultado-de-la-licitacion') && !s.includes('segunda-vuelta'))
    .slice(0, MAX_PAGINAS_EMISIONES);
  // El llamado de una conversión se llama "conversion-de-…" y trae las fechas
  // en la misma tabla.
  const llamados = slugs
    .filter((s) => s.includes('/llamado') || s.startsWith('/noticias/conversion-de-'))
    .slice(0, MAX_PAGINAS_EMISIONES);
  const traer = async (s: string): Promise<Pagina> => ({
    url: `${BASE}${s}`,
    html: await traerHtml(`${BASE}${s}`).catch(() => ''),
  });
  const [r, l] = await Promise.all([Promise.all(resultados.map(traer)), Promise.all(llamados.map(traer))]);
  return cruzarEmisiones(r, l);
}

/**
 * Las emisiones nuevas de las últimas licitaciones, con ticker y fechas.
 * Nunca lanza: si el sitio no responde o cambió de forma, devuelve vacío.
 */
export async function emisionesNuevasRecientes(): Promise<EmisionNueva[]> {
  try {
    return await memo('emisiones-nuevas', TTL_NO_HALLADO_MS, buscarEmisionesNuevas);
  } catch {
    return [];
  }
}

/** Qué dice de la denominación la primera letra del ticker. */
const FAMILIA: Record<string, RegExp> = {
  S: /CAPITALIZABLE EN PESOS/,
  T: /CAPITALIZABLE EN PESOS/,
  X: /\bCER\b/,
  D: /D[OÓ]LAR/,
  M: /TAMAR/,
};

/**
 * La emisión de un ticker: la que lo nombra, o si el resultado no escribió
 * el ticker, la única emisión nueva sin ticker con el vencimiento y el tipo
 * que dice el ticker (M30A7: TAMAR al 30/04/2027). Si hay más de una, no se
 * elige.
 */
export function deducirEmision(symbol: string, lista: readonly EmisionNueva[]): EmisionNueva | null {
  const exacta = lista.find((e) => e.symbol === symbol);
  if (exacta) return exacta;
  const m = /^([A-Z])(\d{2})([A-Z])(\d)$/.exec(symbol);
  const familia = m && FAMILIA[m[1]];
  if (!familia) return null;
  const posibles = lista.filter(
    (e) => e.symbol === null && familia.test(e.denominacion) && tickerCoincideConVencimiento(symbol, e.vencimiento),
  );
  return posibles.length === 1 ? { ...posibles[0], symbol } : null;
}

/** Una ficha equivalente a la de BYMA, con lo que se sabe de una emisión nueva. */
export function fichaDeEmision(e: EmisionNueva): BymaFicha | null {
  if (!e.emision || !e.symbol) return null;
  return {
    symbol: e.symbol,
    denominacion: e.denominacion,
    moneda: /D[OÓ]LAR/.test(e.denominacion) ? 'Dólares' : 'Pesos',
    fechaEmision: e.emision,
    fechaVencimiento: e.vencimiento,
    formaAmortizacion: '',
    interes: '',
    codigoIsin: '',
    emisor: `Gobierno Nacional (resultado de licitación del ${e.licitacion}, Secretaría de Finanzas)`,
  };
}

/**
 * La ficha de una especie que BYMA todavía no cargó, armada con lo que
 * publica Finanzas. Null si no es una emisión nueva reciente o si no se pudo
 * establecer su fecha de emisión.
 *
 * Trae sólo lo que las reglas de clasificación necesitan: denominación,
 * moneda, emisor y fechas. Sin ISIN, y sin tasa: la TEM la busca aparte
 * `temDeLicitacion`, que la comprueba contra la TIREA.
 */
export async function fichaDeLicitacion(symbol: string, signal?: AbortSignal): Promise<BymaFicha | null> {
  const espera = emisionesNuevasRecientes();
  const lista = signal
    ? await Promise.race([
        espera,
        new Promise<EmisionNueva[]>((resolve) => {
          if (signal.aborted) resolve([]);
          signal.addEventListener('abort', () => resolve([]), { once: true });
        }),
      ])
    : await espera;
  const e = deducirEmision(symbol, lista);
  return e ? fichaDeEmision(e) : null;
}
