# Dólar linked

Curva de los títulos del Tesoro vinculados al dólar oficial. Volver al [README](../README.md).

## Qué papeles

Letras (D30O6, D30N6, D15E7, D31M7, D10Y7), bonos (TZV27, TZV28, TZVD8) y el
dual TAMAR / dólar linked TMVE8. El universo es dinámico como el resto: un
título nuevo entra solo si la ficha de BYMA dice "vinculada al dólar" o
"dólar linked" y el emisor es el Gobierno Nacional. Precios de los mismos
dos paneles de BYMA que tasa fija y CER.

## Dos tipos de cambio distintos

- **Spot, para valuar hoy:** el cierre mayorista de A3 (UST$T, contado,
  segmento mayorista, último precio de la rueda). Los feriados de Estados
  Unidos no hay transferencia de contado, pero el mercado de cambios opera
  el dólar local (USMEP, contado, mayorista), y ese día se usa ése: en 474
  ruedas con los dos la diferencia tuvo mediana 0,000%, promedio absoluto
  0,05% y máximo 0,63%. La `fuente` del spot dice cuál se tomó.
- **A3500, contractual:** el que fija con cuántos pesos se suscribió y
  cuánto paga cada título. No valúa nada hoy.

Las condiciones se verificaron en la norma de emisión de cada papel
(`src/lib/universes/dolar-linked-condiciones.ts`, con el link). Los nueve
dicen lo mismo:

- suscripción: A3500 del día hábil previo a la licitación (T-1);
- pago: A3500 del **tercer día hábil previo a la fecha de pago**.

El dual llama a la primera "tipo de cambio inicial" y la usa además para su
pata TAMAR. La ficha de BYMA sólo escribe la regla en TZV27; por eso la
regla vive en código y no se asume. Un papel nuevo la toma del llamado de su
licitación, que la escribe en la tabla del instrumento (ver `datos.md`,
«Condiciones de una TAMAR o un dólar linked nuevo»); si no, entra a la
curva, pero sin fecha de fijación y con un aviso en `warnings`.

D10Y7: la norma dice emisión 17/07/2026 y la ficha 16/07/2026. Manda la
norma; no cambia la TIR.

El cierre de A3 y el A3500 no son el mismo número. En las veinte ruedas al
07/10/2026 se apartaron entre −4,26 y +4,39 pesos (−0,28% a +0,29%), 1,53
pesos en promedio absoluto. `npm run validate:dolar-linked` lo repite.

## Rendimiento

    TIR = (100 × spot A3 / precio)^(365/días) − 1

La tasa sobre el dólar oficial: lo que rinde por encima de la devaluación.
Puede ser negativa. Actual/365, días de la liquidación T+1 al vencimiento.
TEM con exponente 30/días. En el dual es la de la pata dólar, un piso: el
precio incluye además la opción de cobrar TAMAR.

Eje X: **duration modificada**, plazo / 365 / (1 + TIR). Son cero cupón, así
que la de Macaulay es el plazo.

## La pantalla

Curva y tabla de precios, nada más (la devaluación implícita no va acá).
En la cabecera, el mayorista de A3 con que se calcula la TIR. La tabla
lleva precio, variación, TEM, TIR, TC implícito (precio / 100) y TC
inicial; la duration modificada es el eje de la curva y no va en la
tabla. La foto diaria guarda la duration modificada
para que la comparación con otra rueda use el mismo eje.

## La curva

**Parábola**, `TIR = a + b · x + c · x²` con x la duration modificada, no
la logarítmica de tasa fija y CER. La familia no tiene esa forma: rinde
poco hasta mediados de 2027 y mucho más en 2028, después de las
elecciones, y la logarítmica —que sube rápido en el corto y se aplana—
pasaba por el medio (R² 0,23 el 09/10/2026, contra 0,76 la parábola).

Probada sobre las 344 ruedas guardadas con cuatro papeles o más (10/2024
a 10/2026), con medianas para que no manden los días extremos:

| | logarítmica | parábola |
|---|---|---|
| distancia a los papeles | 2,12 pp | 1,13 pp |
| distancia a los papeles, sólo 2026 | 2,81 pp | 1,49 pp |
| salto diario a 1 año | 0,38 pp | 0,50 pp |
| salto diario a 1,5 años | 0,32 pp | 0,40 pp |

Queda a la mitad de distancia de los papeles y salta apenas más de un día
al otro. Fuera del rango de los papeles una parábola se dispara (a tres
años daba 33%): se dibuja sólo entre el primero y el último y no se
extrapola. Con menos de cuatro papeles no se dibuja.

Entran todos los papeles sin marca de calidad, **el dual incluido**
(decisión del 12/10/2026: su TIR, la de la pata dólar, queda pegada a la
curva de los demás). **No hay mínimo de días**: el papel más corto entra
siempre (`sinMinimoDeHabiles`). La forma es una propiedad del universo
(`vista.modeloCurva`); tasa fija y CER siguen con la logarítmica.

## En vivo, con el mayorista de la misma rueda

La curva va en vivo como tasa fija y CER: con la rueda abierta, precios del
panel de BYMA y el último mayorista de A3 de hoy; con el mercado cerrado,
el cierre de la última rueda. El mayorista se toma siempre de la misma
rueda que los precios. El de hoy sale del resumen de A3, que trae la fecha
de liquidación (en contado, la de la rueda): sin fecha no se sabría si el
precio quedó de ayer. Si no hay mayorista de esa rueda, los papeles salen
sin TIR. Sólo el breakeven y la devaluación implícita usan cierres.

La devaluación implícita (sección siguiente) pide además los cuatro
insumos de la misma rueda: bonos, LECAPs, mayorista y futuros. Si a la
última rueda terminada le falta alguno, baja a la anterior en que estén
todos, y `insumos` en la respuesta dice de qué rueda es cada uno.

| insumo | fuente | cierra | disponible |
|---|---|---|---|
| bonos dólar linked | BYMA | 17:00 | en vivo, 20 min de retraso |
| LECAP / BONCAP | BYMA | 17:00 | en vivo, 20 min de retraso |
| mayorista | A3, mercado de cambios | 15:00 | en vivo; el histórico, a la noche |
| futuros DLR | A3 (ex Matba Rofex), precio de ajuste | 15:00 | a la noche |
| A3500 | BCRA | — | en la API el mismo día |

**Desfasaje:** el mercado de cambios cierra a las 15:00 y los bonos siguen
hasta las 17:00. Después de las 15 la TIR se calcula con el último
mayorista del día: lo que se mueva el dólar en esas dos horas queda en los
precios de los bonos y no en el spot.

La API de cierres de A3 devuelve como mucho 100 filas sin avisar que cortó;
con doce contratos por rueda se pide de a una semana.

## Devaluación implícita

`GET /api/devaluacion`, de la misma rueda que la curva (`armarRueda`).

**No se muestra en la ventana dólar linked** (decisión del 08/10/2026): la
ventana es la curva y la tabla de precios. La devaluación implícita queda
calculada para una futura sección de futuros.

**De futuros, la principal.** Cada contrato mensual de A3 liquida contra el
A3500 del último hábil de su mes. Por contrato: precio de ajuste / spot A3
− 1 hasta ese día, mensualizada a 30 días, TNA (directa × 365 / días) y
TEA. Mes a mes: cada contrato contra el anterior; el primero, contra el
spot. No usa bonos ni tasa fija.

**De bonos, la secundaria.** Fisher entre la curva de tasa fija y la dólar
linked, las dos ajustadas contra los días al vencimiento y leídas en la
misma fecha:

    1 + devaluación = ((1 + TEA tasa fija) / (1 + TIR dólar linked))^(días/365)

La fecha sale de la convención de pago: un dólar linked que vence en t
cobra el A3500 de t − 3 hábiles, así que para el futuro de un mes se leen
las curvas en (último hábil del mes) + 3 hábiles. Los dos miden el mismo
A3500. Sólo dentro del tramo que cubren las dos curvas; hoy el techo lo
pone tasa fija (265 días).

Las dos lecturas parten del spot de A3 y llegan a un A3500, así que el
primer mes carga además la diferencia entre los dos (el 07/10, el cierre de
A3 estuvo 0,24% abajo del A3500).

Si la diferencia bonos − futuros cambia de signo o se mueve más de 0,25 pp
de un mes al siguiente, va a `warnings`. No se suaviza.

**Lo que no cierra.** La curva dólar linked con todos los papeles pasa
lejos de los del tramo corto: los dos bonos de 2028 (10,6–11,5%) la
empinan y a 174 días da 5,6% contra 2,5% de D31M7. Ajustándola sólo con los
papeles del tramo común queda pegada a ellos pero el R² sigue en 0,46,
porque el tramo corto no es monótono (4,9%, 3,7%, 1,5%, 2,5%, 3,1%). Medido
el 07/10, la devaluación acumulada a mayo de 2027 da 15,1% en futuros, 13,5%
con la curva entera y 16,3% con la del tramo. La de bonos depende del
ajuste en más de un punto; la de futuros no.

Decisión (08/10/2026): la curva dólar linked va con **todos los papeles de
la familia**, también para la devaluación de bonos, aunque los de 2028 la
empinen. No se ajusta por tramo como la curva real del breakeven. Quedan
afuera sólo el dual y los marcados por calidad, como en la pantalla.
