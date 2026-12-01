/**
 * Emisiones nuevas leídas de Finanzas: lo que reemplaza a la ficha de BYMA
 * mientras no se publica. Las páginas de prueba reproducen la forma de las
 * reales (resultado y llamado de la licitación del 26/11/2026, conversión
 * del 17/11/2026), reducidas a lo que se lee.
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
} from '../src/lib/sources/finanzas';
import { clasificar } from '../src/lib/universes/tasa-fija-clasificador';
import { clasificarTamar } from '../src/lib/universes/tamar-clasificador';

const fila = (...celdas: string[]) => `<tr>${celdas.map((c) => `<td>${c}</td>`).join('')}</tr>`;
const pagina = (fecha: string, cuerpo: string) => `<html><article><h1>Título</h1><p>${fecha}</p>${cuerpo}</article></html>`;

const RESULTADO_26_11 = pagina(
  '26 de noviembre de 2026',
  `<table>${fila('LETRA DEL TESORO NACIONAL CAPITALIZABLE EN PESOS CON VENCIMIENTO 16 DE FEBRERO DE 2027 (S16F7 - nueva) (***)', '$ 7.000.000', '2,20%', '29,84%')}
   ${fila('BONO DEL TESORO NACIONAL EN PESOS CERO CUPÓN CON AJUSTE POR CER VENCIMIENTO 31 DE MAYO DE 2027 (TZXY7 - reapertura)', '$ 1.287,00', '4,92%')}
   ${fila('LETRA DEL TESORO NACIONAL EN PESOS A TASA TAMAR CON VENCIMIENTO 10 DE MAYO DE 2027 (M10Y7 – nueva)', '4,00%', '31,43%')}</table>`,
);

const LLAMADO_24_11 = pagina(
  '24 de noviembre de 2026',
  `<p>a. LETRA DEL TESORO NACIONAL CAPITALIZABLE EN PESOS CON VENCIMIENTO 16 DE FEBRERO DE 2027 (nueva);</p>
   <p>e. LETRA DEL TESORO NACIONAL EN PESOS A TASA TAMAR CON VENCIMIENTO 10 DE MAYO DE 2027 (nueva);</p>
   <p>La liquidación de todas las ofertas recibidas y adjudicadas se efectuará el día lunes 30 de noviembre de 2026 (T+2).</p>
   <table>${fila('Fecha de emisión', '30 de noviembre de 2026')}${fila('Fecha de vencimiento', '16 de febrero de 2027')}</table>`,
);

/** El llamado anterior, con otra letra nueva y otra fecha de emisión. */
const LLAMADO_05_11 = pagina(
  '05 de noviembre de 2026',
  `<p>LETRA DEL TESORO NACIONAL EN PESOS A TASA TAMAR CON VENCIMIENTO 30 DE ABRIL DE 2027 (nueva)</p>
   <table>${fila('Fecha de emisión', '13 de noviembre de 2026')}${fila('Fecha de vencimiento', '30 de abril de 2027')}</table>`,
);

test('resultado: toma las emisiones nuevas con su ticker, no las reaperturas', () => {
  assert.deepEqual(nuevasEnResultado(RESULTADO_26_11), [
    {
      symbol: 'S16F7',
      denominacion: 'LETRA DEL TESORO NACIONAL CAPITALIZABLE EN PESOS CON VENCIMIENTO 16 DE FEBRERO DE 2027',
      vencimiento: '2027-02-16',
    },
    {
      symbol: 'M10Y7',
      denominacion: 'LETRA DEL TESORO NACIONAL EN PESOS A TASA TAMAR CON VENCIMIENTO 10 DE MAYO DE 2027',
      vencimiento: '2027-05-10',
    },
  ]);
});

test('resultado: una fila cuyo ticker no dice su vencimiento se descarta', () => {
  const mal = pagina('26 de noviembre de 2026', `<table>${fila('LETRA DEL TESORO NACIONAL CAPITALIZABLE EN PESOS CON VENCIMIENTO 16 DE FEBRERO DE 2027 (S16L7 - nueva)', '2,50%')}</table>`);
  assert.deepEqual(nuevasEnResultado(mal), []);
  assert.equal(tickerCoincideConVencimiento('S16F7', '2027-02-16'), true);
  assert.equal(tickerCoincideConVencimiento('D12M7', '2027-03-12'), true);
  assert.equal(tickerCoincideConVencimiento('M10Y7', '2027-05-10'), true);
  assert.equal(tickerCoincideConVencimiento('S16F7', '2027-07-16'), false);
  assert.equal(tickerCoincideConVencimiento('TZX28', '2028-06-30'), true);
});

test('llamado: emisión por vencimiento, y la liquidación como respaldo', () => {
  const l = leerLlamado(LLAMADO_24_11);
  assert.equal(l.emisionPorVencimiento.get('2027-02-16'), '2026-11-30');
  assert.equal(l.liquidacion, '2026-11-30');
});

test('cruce: cada emisión toma la fecha de su propio llamado', () => {
  const e = cruzarEmisiones([RESULTADO_26_11], [LLAMADO_24_11, LLAMADO_05_11]);
  assert.deepEqual(
    e.map((x) => [x.symbol, x.emision, x.licitacion]),
    [
      ['S16F7', '2026-11-30', '2026-11-26'],
      // No tiene tabla propia en el llamado de prueba: vale la liquidación.
      ['M10Y7', '2026-11-30', '2026-11-26'],
    ],
  );
});

test('cruce: sin llamado que la ofrezca, no hay fecha de emisión', () => {
  const e = cruzarEmisiones([RESULTADO_26_11], [LLAMADO_05_11]);
  assert.deepEqual(e.map((x) => x.emision), [null, null]);
  assert.equal(fichaDeEmision(e[0]), null);
});

test('resultado sin ticker: se deduce por vencimiento y tipo, sólo si es una', () => {
  const sinTicker: EmisionNueva = {
    symbol: null,
    denominacion: 'LETRA DEL TESORO NACIONAL EN PESOS A TASA TAMAR CON VENCIMIENTO 30 DE ABRIL DE 2027',
    vencimiento: '2027-04-30',
    emision: '2026-11-13',
    licitacion: '2026-11-11',
  };
  assert.equal(deducirEmision('M30A7', [sinTicker])?.symbol, 'M30A7');
  // Mismo vencimiento, otro tipo: una LECAP S30A7 no es esa TAMAR.
  assert.equal(deducirEmision('S30A7', [sinTicker]), null);
  // Dos candidatas iguales: no se elige.
  assert.equal(deducirEmision('M30A7', [sinTicker, { ...sinTicker }]), null);
});

test('la ficha armada la clasifican las mismas reglas que a la de BYMA', () => {
  const [lecap, tamar] = cruzarEmisiones([RESULTADO_26_11], [LLAMADO_24_11]);
  const f1 = fichaDeEmision(lecap)!;
  const f2 = fichaDeEmision(tamar)!;
  assert.equal(clasificar(f1).esMiembro, true);
  assert.equal(clasificar(f2).esMiembro, false);
  assert.equal(clasificarTamar(f2).esMiembro, true);
  assert.equal(f1.fechaEmision, '2026-11-30');
  // Sin tasa en la ficha: la TEM sale de temDeLicitacion, con su control.
  assert.equal(f1.interes, '');
});
