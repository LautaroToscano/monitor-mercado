import type { EmisionNueva } from '../sources/finanzas';
import type { CondicionesDolarLinked } from './dolar-linked-condiciones';
import type { CondicionesTamar } from './tamar-condiciones';

/**
 * Condiciones de una TAMAR o un dólar linked nuevo, leídas en el llamado y el
 * resultado de su licitación.
 *
 * Hasta el 30/11/2026 se cargaban a mano desde el Boletín Oficial, y un papel
 * nuevo quedaba con un aviso hasta que alguien lo hiciera. La norma repite lo
 * que ya dice el llamado de Finanzas, que sale días antes: la tabla de cada
 * instrumento escribe la regla del tipo de cambio de un dólar linked y la
 * definición de la TAMAR de una LETAMAR, y el resultado da el margen de corte.
 *
 * No se supone nada: se lee el texto y se exige que diga lo que dicen todas
 * las normas cargadas. Si dice otra cosa (otro promedio, otra base, un dual),
 * no hay condiciones automáticas y el papel sigue con su aviso para cargarlo
 * a mano. Lo cargado a mano desde la norma manda siempre.
 */

export type Resultado<C> = { condiciones: C } | { motivo: string };

const ORDINAL: Record<string, number> = { primer: 1, segundo: 2, tercer: 3, cuarto: 4, quinto: 5 };

/** La fila de la tabla del instrumento cuyo rótulo calza. */
function fila(e: EmisionNueva, rotulo: RegExp): string {
  return e.llamado?.detalle.find(([r]) => rotulo.test(r ?? ''))?.[1] ?? '';
}

function textoDelDetalle(e: EmisionNueva): string {
  return (e.llamado?.detalle ?? []).map((f) => f.join(' ')).join(' ');
}

function norma(e: EmisionNueva): string {
  const [a, m, d] = e.llamado!.fecha.split('-');
  return `Llamado a licitación de la Secretaría de Finanzas del ${d}/${m}/${a} (condiciones del instrumento)`;
}

/**
 * Una LETAMAR: TAMAR pura, capitalizable, íntegra al vencimiento. Lo que se
 * exige del texto es lo que usa la valuación (ver `tamar-condiciones.ts`):
 * promedio desde diez hábiles antes de la emisión hasta diez antes del
 * vencimiento, días 30/360, TAMAR TEM capitalizable mensualmente.
 */
export function condicionesTamarDeLicitacion(e: EmisionNueva): Resultado<CondicionesTamar> {
  if (!/A TASA TAMAR/.test(e.denominacion) || /DUAL/.test(e.denominacion)) {
    return { motivo: 'no es una letra TAMAR pura (un dual se carga a mano)' };
  }
  if (!e.emision || !e.llamado?.detalle.length) return { motivo: 'no se encontró su llamado con la fecha de emisión' };
  const texto = textoDelDetalle(e);
  const exigido: [string, RegExp][] = [
    ['TAMAR TEM capitalizable mensualmente', /TAMAR TEM.{0,20}capitalizable mensualmente/i],
    ['días 30/360', /\(30\/360\)/],
    [
      'promedio desde diez hábiles antes de la emisión hasta diez antes del vencimiento',
      /promedio aritm[eé]tico simple.*desde diez \(10\) d[ií]as h[aá]biles antes del inicio de la fecha de emisi[oó]n hasta diez \(10\) d[ií]as h[aá]biles antes de la fecha (de )?vencimiento/i,
    ],
  ];
  const falta = exigido.filter(([, r]) => !r.test(texto)).map(([n]) => n);
  if (!/[ií]ntegra al vencimiento/i.test(fila(e, /^amortizaci/i))) falta.push('amortización íntegra al vencimiento');
  if (falta.length) return { motivo: `el llamado no dice lo de siempre: ${falta.join(', ')}` };
  // Un margen fuera de esto no es un corte de licitación, es una celda mal leída.
  if (e.margen === null || !(e.margen >= 0 && e.margen < 0.2)) return { motivo: 'el resultado no trae un margen de corte legible' };
  const [a, m, d] = e.licitacion.split('-');
  return {
    condiciones: {
      tipo: 'tamar',
      norma: norma(e),
      fuente: e.llamado.url,
      emision: e.emision,
      vencimiento: e.vencimiento,
      margen: Number(e.margen.toFixed(6)),
      fuenteMargen: `licitación del ${d}/${m}/${a} (${e.fuenteResultado})`,
    },
  };
}

/**
 * Un dólar linked cero cupón. La regla de pago se lee de la fila "Tipo de
 * cambio aplicable" ("…correspondiente al tercer día hábil previo a la fecha
 * de pago") y la de suscripción de "Suscripción": el A3500 del hábil previo a
 * la licitación o, en una conversión, con el título elegible (sin tipo de
 * cambio inicial, como D29E7).
 */
export function condicionesDolarLinkedDeLicitacion(e: EmisionNueva): Resultado<CondicionesDolarLinked> {
  if (!/VINCULAD[AO] AL D[OÓ]LAR|D[OÓ]LAR LINKED/.test(e.denominacion) || /DUAL/.test(e.denominacion)) {
    return { motivo: 'no es un dólar linked simple (un dual se carga a mano)' };
  }
  if (!e.emision || !e.llamado?.detalle.length) return { motivo: 'no se encontró su llamado con la fecha de emisión' };
  if (!/cero cup[oó]n/i.test(fila(e, /^intereses/i)) || !/[ií]ntegra al vencimiento/i.test(fila(e, /^amortizaci/i))) {
    return { motivo: 'el llamado no lo describe como cero cupón íntegro al vencimiento' };
  }
  const aplicable = fila(e, /^tipo de cambio aplicable/i);
  const pago = /3500.*correspondiente al (primer|segundo|tercer|cuarto|quinto) d[ií]a h[aá]bil previo a la fecha de pago/i.exec(aplicable);
  if (!pago) return { motivo: 'el llamado no dice qué A3500 paga' };
  const suscripcion = fila(e, /^suscripci/i);
  const conversion = /t[ií]tulo elegible/i.test(suscripcion);
  if (!conversion && !/3500.*d[ií]a h[aá]bil previo a la fecha de licitaci[oó]n/i.test(suscripcion)) {
    return { motivo: 'el llamado no dice con qué A3500 se suscribe' };
  }
  const ordinal = pago[1].toLowerCase();
  return {
    condiciones: {
      norma: norma(e),
      fuente: e.llamado.url,
      licitacion: conversion ? null : e.licitacion,
      emision: e.emision,
      habilesFijacionPago: ORDINAL[ordinal],
      habilesTcInicial: 1,
      reglaPago: `A3500 del ${ordinal} día hábil previo a la fecha de pago`,
    },
  };
}
