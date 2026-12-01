/**
 * Emisiones nuevas leídas de Finanzas: la ficha mientras BYMA no la publica,
 * y las condiciones de una TAMAR o un dólar linked nuevo. Las páginas de
 * prueba reproducen la forma de las reales (resultado y llamado de la
 * licitación del 26/11/2026), reducidas a lo que se lee.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cruzarEmisiones,
  deducirEmision,
  fichaDeEmision,
  leerLlamado,
  nuevasEnResultado,
  tickerCoincideConVencimiento,
  type EmisionNueva,
  type Pagina,
} from '../src/lib/sources/finanzas';
import {
  condicionesDolarLinkedDeLicitacion,
  condicionesTamarDeLicitacion,
} from '../src/lib/universes/condiciones-licitacion';
import { clasificar } from '../src/lib/universes/tasa-fija-clasificador';
import { clasificarTamar } from '../src/lib/universes/tamar-clasificador';

const fila = (...celdas: string[]) => `<tr>${celdas.map((c) => `<td>${c}</td>`).join('')}</tr>`;
const pagina = (url: string, fecha: string, cuerpo: string): Pagina => ({
  url,
  html: `<html><article><h1>Título</h1><p>${fecha}</p>${cuerpo}</article></html>`,
});

const LECAP = 'LETRA DEL TESORO NACIONAL CAPITALIZABLE EN PESOS CON VENCIMIENTO 16 DE FEBRERO DE 2027';
const LETAMAR = 'LETRA DEL TESORO NACIONAL EN PESOS A TASA TAMAR CON VENCIMIENTO 10 DE MAYO DE 2027';
const LELINK = 'LETRA DEL TESORO NACIONAL VINCULADA AL DÓLAR ESTADOUNIDENSE CERO CUPÓN CON VENCIMIENTO 12 DE MARZO DE 2027';

const RESULTADO_26_11 = pagina(
  'https://finanzas/resultado-18',
  '26 de noviembre de 2026',
  `<table>${fila('TITULOS', 'VNO Adjudicado', 'TEM de corte', 'TIREA')}
     ${fila(`${LECAP} (S16F7 - nueva) (***)`, '$ 7.000.000', '2,20%', '29,84%')}
     ${fila('BONO DEL TESORO NACIONAL EN PESOS CERO CUPÓN CON AJUSTE POR CER VENCIMIENTO 31 DE MAYO DE 2027 (TZXY7 - reapertura)', '$ 1.287,00', '4,92%')}</table>
   <table>${fila('TITULO', 'VNO Adjudicado', 'Margen de corte s/ TAMAR', 'TIREA')}
     ${fila(`${LETAMAR} (M10Y7 – nueva)`, '$ 6.100.799', '4,00%', '31,43%')}</table>
   <table>${fila('TITULOS', 'VNO Adjudicado', 'Precio de corte por cada VNO USD 1.000', 'TIREA')}
     ${fila(`${LELINK} (D12M7 - nueva)`, 'USD 317', 'USD 985,15', '5,42%')}</table>`,
);

const DETALLE_TAMAR = `<table>${fila('Fecha de emisión', '30 de noviembre de 2026')}${fila('Fecha de vencimiento', '10 de mayo de 2027')}
  ${fila('Amortización', 'Íntegra al vencimiento')}
  ${fila('Intereses', 'Devengará intereses a la tasa efectiva mensual “TAMAR TEM” capitalizable mensualmente hasta el vencimiento del instrumento. Los intereses serán calculados sobre la base de meses de treinta (30) días y años de trescientos sesenta (360) días (30/360).')}
  ${fila('', 'TAMAR: se determinará como el promedio aritmético simple de la tasa de interés para depósitos a plazo fijo de más de mil millones de pesos ($ 1.000.000.000) - TAMAR promedio bancos privados -, calculado considerando las tasas publicadas, durante el plazo del título, por el BCRA desde diez (10) días hábiles antes del inicio de la fecha de emisión hasta diez (10) días hábiles antes de la fecha vencimiento.')}
  ${fila('', 'MARGEN: será determinado en la licitación')}</table>`;

const DETALLE_LELINK = `<table>${fila('Fecha de emisión', '30 de noviembre de 2026')}${fila('Fecha de vencimiento', '12 de marzo de 2027')}
  ${fila('Suscripción', 'Pesos al tipo de cambio de referencia publicado por el BCRA en función de la Comunicación "A" 3500 correspondiente al día hábil previo a la fecha de licitación (T-1)')}
  ${fila('Tipo de cambio aplicable', 'Es el tipo de cambio de referencia publicado por el BCRA en función de la Comunicación "A" 3500 correspondiente al tercer día hábil previo a la fecha de pago')}
  ${fila('Amortización', 'Íntegra al vencimiento al tipo de cambio aplicable')}${fila('Intereses', 'Cero cupón')}</table>`;

const llamado24 = (detalleTamar = DETALLE_TAMAR) =>
  pagina(
    'https://finanzas/llamado-17',
    '24 de noviembre de 2026',
    `<p>a. ${LECAP} (nueva);</p><p>e. ${LETAMAR} (nueva);</p><p>g. ${LELINK} (nueva), y</p>
     <p>La liquidación de todas las ofertas recibidas y adjudicadas se efectuará el día lunes 30 de noviembre de 2026 (T+2).</p>
     <table>${fila('Fecha de emisión', '30 de noviembre de 2026')}${fila('Fecha de vencimiento', '16 de febrero de 2027')}</table>
     ${detalleTamar}${DETALLE_LELINK}`,
  );

/** El llamado anterior, con otra letra nueva y otra fecha de emisión. */
const LLAMADO_05_11 = pagina(
  'https://finanzas/llamado-16',
  '05 de noviembre de 2026',
  `<p>LETRA DEL TESORO NACIONAL EN PESOS A TASA TAMAR CON VENCIMIENTO 30 DE ABRIL DE 2027 (nueva)</p>
   <table>${fila('Fecha de emisión', '13 de noviembre de 2026')}${fila('Fecha de vencimiento', '30 de abril de 2027')}</table>`,
);

const emisiones = (llamado = llamado24()) => cruzarEmisiones([RESULTADO_26_11], [llamado, LLAMADO_05_11]);
const de = (symbol: string, lista = emisiones()) => lista.find((e) => e.symbol === symbol)!;

test('resultado: toma las emisiones nuevas con su ticker, y el margen de su columna', () => {
  assert.deepEqual(
    nuevasEnResultado(RESULTADO_26_11.html).map((n) => [n.symbol, n.vencimiento, n.margen]),
    [
      ['S16F7', '2027-02-16', null],
      ['M10Y7', '2027-05-10', 0.04],
      ['D12M7', '2027-03-12', null],
    ],
  );
});

test('resultado: una fila cuyo ticker no dice su vencimiento se descarta', () => {
  const mal = pagina('u', '26 de noviembre de 2026', `<table>${fila(`${LECAP} (S16L7 - nueva)`, '2,50%')}</table>`);
  assert.deepEqual(nuevasEnResultado(mal.html), []);
  assert.equal(tickerCoincideConVencimiento('S16F7', '2027-02-16'), true);
  assert.equal(tickerCoincideConVencimiento('D12M7', '2027-03-12'), true);
  assert.equal(tickerCoincideConVencimiento('M10Y7', '2027-05-10'), true);
  assert.equal(tickerCoincideConVencimiento('S16F7', '2027-07-16'), false);
  assert.equal(tickerCoincideConVencimiento('TZX28', '2028-06-30'), true);
});

test('llamado: emisión y tabla de cada instrumento por vencimiento, y la liquidación', () => {
  const l = leerLlamado(llamado24().html);
  assert.equal(l.emisionPorVencimiento.get('2027-02-16'), '2026-11-30');
  assert.equal(l.liquidacion, '2026-11-30');
  assert.ok(l.detallePorVencimiento.get('2027-03-12')?.some(([r]) => r === 'Tipo de cambio aplicable'));
});

test('cruce: cada emisión toma la fecha de su propio llamado', () => {
  assert.deepEqual(
    emisiones().map((x) => [x.symbol, x.emision, x.licitacion, x.llamado?.url]),
    [
      ['S16F7', '2026-11-30', '2026-11-26', 'https://finanzas/llamado-17'],
      ['M10Y7', '2026-11-30', '2026-11-26', 'https://finanzas/llamado-17'],
      ['D12M7', '2026-11-30', '2026-11-26', 'https://finanzas/llamado-17'],
    ],
  );
});

test('cruce: sin llamado que la ofrezca, no hay fecha de emisión', () => {
  const e = cruzarEmisiones([RESULTADO_26_11], [LLAMADO_05_11]);
  assert.deepEqual(e.map((x) => x.emision), [null, null, null]);
  assert.equal(fichaDeEmision(e[0]), null);
});

test('resultado sin ticker: se deduce por vencimiento y tipo, sólo si es una', () => {
  const sinTicker: EmisionNueva = {
    symbol: null,
    denominacion: 'LETRA DEL TESORO NACIONAL EN PESOS A TASA TAMAR CON VENCIMIENTO 30 DE ABRIL DE 2027',
    vencimiento: '2027-04-30',
    emision: '2026-11-13',
    licitacion: '2026-11-11',
    fuenteResultado: 'u',
    margen: 0.025,
    llamado: null,
  };
  assert.equal(deducirEmision('M30A7', [sinTicker])?.symbol, 'M30A7');
  // Mismo vencimiento, otro tipo: una LECAP S30A7 no es esa TAMAR.
  assert.equal(deducirEmision('S30A7', [sinTicker]), null);
  // Dos candidatas iguales: no se elige.
  assert.equal(deducirEmision('M30A7', [sinTicker, { ...sinTicker }]), null);
});

test('la ficha armada la clasifican las mismas reglas que a la de BYMA', () => {
  const f1 = fichaDeEmision(de('S16F7'))!;
  const f2 = fichaDeEmision(de('M10Y7'))!;
  assert.equal(clasificar(f1).esMiembro, true);
  assert.equal(clasificar(f2).esMiembro, false);
  assert.equal(clasificarTamar(f2).esMiembro, true);
  assert.equal(f1.fechaEmision, '2026-11-30');
  // Sin tasa en la ficha: la TEM sale de temDeLicitacion, con su control.
  assert.equal(f1.interes, '');
});

test('TAMAR nueva: condiciones leídas del llamado y margen del resultado', () => {
  const r = condicionesTamarDeLicitacion(de('M10Y7'));
  assert.ok('condiciones' in r, JSON.stringify(r));
  assert.deepEqual(
    { ...r.condiciones, norma: undefined, fuenteMargen: undefined },
    { tipo: 'tamar', norma: undefined, fuente: 'https://finanzas/llamado-17', emision: '2026-11-30', vencimiento: '2027-05-10', margen: 0.04, fuenteMargen: undefined },
  );
  assert.match(r.condiciones.fuenteMargen, /licitación del 26\/11\/2026 \(https:\/\/finanzas\/resultado-18\)/);
});

test('TAMAR nueva: si el llamado define otro promedio, no hay condiciones automáticas', () => {
  const otro = llamado24(DETALLE_TAMAR.replace('desde diez (10) días hábiles antes del inicio', 'desde cinco (5) días hábiles antes del inicio'));
  const r = condicionesTamarDeLicitacion(de('M10Y7', emisiones(otro)));
  assert.ok('motivo' in r && /promedio/.test(r.motivo));
  // Una LECAP o un dólar linked no son una TAMAR.
  assert.ok('motivo' in condicionesTamarDeLicitacion(de('S16F7')));
  assert.ok('motivo' in condicionesTamarDeLicitacion(de('D12M7')));
});

test('dólar linked nuevo: qué A3500 paga y con cuál se suscribe, leídos del llamado', () => {
  const r = condicionesDolarLinkedDeLicitacion(de('D12M7'));
  assert.ok('condiciones' in r, JSON.stringify(r));
  const { norma: _n, ...resto } = r.condiciones;
  assert.deepEqual(resto, {
    fuente: 'https://finanzas/llamado-17',
    licitacion: '2026-11-26',
    emision: '2026-11-30',
    habilesFijacionPago: 3,
    habilesTcInicial: 1,
    reglaPago: 'A3500 del tercer día hábil previo a la fecha de pago',
  });
});

test('dólar linked nuevo: sin la regla del tipo de cambio escrita, no hay condiciones', () => {
  const original = llamado24();
  const sinRegla = { ...original, html: original.html.replace('correspondiente al tercer día hábil previo a la fecha de pago', 'a definir') };
  const r = condicionesDolarLinkedDeLicitacion(de('D12M7', cruzarEmisiones([RESULTADO_26_11], [sinRegla])));
  assert.ok('motivo' in r && /qué A3500 paga/.test(r.motivo));
});
