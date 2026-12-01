/**
 * Condiciones de las TAMAR y los dólar linked nuevos, leídas en el llamado y
 * el resultado de su licitación (ver `src/lib/universes/condiciones-licitacion.ts`).
 *
 *   npm run refresh:condiciones
 *
 * Lo corre `guardar-cierre.yml` dos veces por día hábil, antes de la foto:
 * una letra licitada el jueves se emite el lunes con sus condiciones ya
 * cargadas. Escribe `src/lib/reference/condiciones-licitacion.json`. Lo que
 * ya estaba se conserva (las condiciones de emisión no cambian) y lo que se
 * cargó a mano desde la norma sale del archivo, porque manda la norma.
 *
 * Los tickers salen del resultado de la licitación o, si el resultado no lo
 * escribe, del panel de BYMA (M30A7 en la licitación del 11/11/2026).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchQuotes } from '../src/lib/sources/byma';
import { deducirEmision, emisionesNuevasRecientes, fichaDeEmision, type EmisionNueva } from '../src/lib/sources/finanzas';
import {
  condicionesDolarLinkedDeLicitacion,
  condicionesTamarDeLicitacion,
} from '../src/lib/universes/condiciones-licitacion';
import { clasificarDolarLinked } from '../src/lib/universes/dolar-linked-clasificador';
import { CONDICIONES_DOLAR_LINKED_DE_LA_NORMA } from '../src/lib/universes/dolar-linked-condiciones';
import { DOLAR_LINKED_PANELS } from '../src/lib/universes/dolar-linked-spec';
import { clasificarTamar } from '../src/lib/universes/tamar-clasificador';
import { CONDICIONES_TAMAR_DE_LA_NORMA } from '../src/lib/universes/tamar-condiciones';
import { TAMAR_PANELS } from '../src/lib/universes/tamar-spec';

const ARCHIVO = join(dirname(fileURLToPath(import.meta.url)), '../src/lib/reference/condiciones-licitacion.json');

type Archivo = { tamar: Record<string, unknown>; dolarLinked: Record<string, unknown> };

function ordenado<T>(o: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
}

async function main() {
  const anterior = JSON.parse(readFileSync(ARCHIVO, 'utf8')) as Archivo;
  const tamar = Object.fromEntries(Object.entries(anterior.tamar).filter(([s]) => !CONDICIONES_TAMAR_DE_LA_NORMA[s]));
  const dolarLinked = Object.fromEntries(
    Object.entries(anterior.dolarLinked).filter(([s]) => !CONDICIONES_DOLAR_LINKED_DE_LA_NORMA[s]),
  );

  const emisiones = await emisionesNuevasRecientes();
  if (emisiones.length === 0) {
    console.log('Finanzas no respondió o no hay emisiones nuevas: queda lo que había.');
    return;
  }

  // Cada emisión con su ticker: el del resultado o, si no lo escribe, el del
  // panel que le corresponde por tipo y vencimiento.
  const conTicker = new Map<string, EmisionNueva>();
  for (const e of emisiones) if (e.symbol) conTicker.set(e.symbol, e);
  if (emisiones.some((e) => !e.symbol)) {
    const paneles = [...new Set([...TAMAR_PANELS, ...DOLAR_LINKED_PANELS])];
    const tickers = await fetchQuotes(paneles)
      .then((q) => [...q.keys()])
      .catch((err) => {
        console.warn(`Panel de BYMA sin respuesta (${(err as Error).message}): sólo los que tienen ticker.`);
        return [] as string[];
      });
    for (const t of tickers) {
      if (conTicker.has(t)) continue;
      const e = deducirEmision(t, emisiones);
      if (e) conTicker.set(t, e);
    }
  }

  const nuevas: string[] = [];
  for (const [symbol, e] of conTicker) {
    const ficha = fichaDeEmision({ ...e, symbol });
    if (!ficha) continue;
    if (clasificarTamar(ficha).esMiembro && !CONDICIONES_TAMAR_DE_LA_NORMA[symbol] && !tamar[symbol]) {
      const r = condicionesTamarDeLicitacion({ ...e, symbol });
      if ('condiciones' in r) {
        tamar[symbol] = r.condiciones;
        nuevas.push(`${symbol} (TAMAR, margen ${(r.condiciones.margen * 100).toFixed(2)}%, emisión ${r.condiciones.emision})`);
      } else console.log(`${symbol}: sin condiciones automáticas, ${r.motivo}`);
    }
    if (clasificarDolarLinked(ficha).esMiembro && !CONDICIONES_DOLAR_LINKED_DE_LA_NORMA[symbol] && !dolarLinked[symbol]) {
      const r = condicionesDolarLinkedDeLicitacion({ ...e, symbol });
      if ('condiciones' in r) {
        dolarLinked[symbol] = r.condiciones;
        nuevas.push(`${symbol} (dólar linked, ${r.condiciones.reglaPago}, emisión ${r.condiciones.emision})`);
      } else console.log(`${symbol}: sin condiciones automáticas, ${r.motivo}`);
    }
  }

  writeFileSync(ARCHIVO, JSON.stringify({ tamar: ordenado(tamar), dolarLinked: ordenado(dolarLinked) }, null, 2) + '\n');
  console.log(nuevas.length ? `Nuevas: ${nuevas.join('; ')}` : 'Sin condiciones nuevas.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
