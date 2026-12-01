# Datos: fuentes, calidad e historia

De dónde salen los precios, cómo se cuida la fuente, qué se marca como dato dudoso y cómo se guarda la historia. Volver al [README](../README.md).

## Fuente de datos

**Principal: BYMA** (`open.bymadata.com.ar`), sin API key.

- `POST /lebacs` — LECAPs (serie S). No está documentado públicamente, pero es
  el único panel que las trae.
- `POST /public-bonds` — BONCAPs (serie T). No incluye las LECAPs, así que
  hacen falta los dos paneles.
- `POST /bnown/fichatecnica/especies/general` — ficha técnica. Se usa offline,
  no en el path del request.

Se eligió por ser la única fuente que trae **fecha de vencimiento**, cierre
anterior y hora del último trade, además de la ficha técnica.

**Si BYMA no responde, la rueda sale de data912** (ver «Reserva: data912»).
Antes hubo otra reserva con data912 y se dio de baja: servía el último precio
conocido sin decir de cuándo era, y un precio de ayer descontado sobre el
horizonte de hoy da tasas infladas (llegó a invertir la curva entera). La
reserva actual fecha cada precio con su rueda y nunca se mezcla con BYMA.

**Descartada: Primary (Matba ROFEX).** Requiere credenciales y su entorno
abierto es paper trading, con precios que no son de mercado real.

- `GET /chart/historical-series/history` — serie diaria por instrumento.
  Requiere el sufijo ` 24HS` en el símbolo.

El fetch es server-side por diseño: además del CORS, todos los cálculos viven
en el backend. El frontend consume `/api/universe/[slug]` y sólo dibuja.

### Cuidar la fuente

BYMA no publica su rate limit pero lo aplica, y lo aplica callado: ante
demasiados pedidos deja de completar el handshake TCP y descarta los paquetes
sin RST. Desde afuera se parece exactamente a una caída del servicio — DNS
resuelve, `www.byma.com.ar` responde 200, y `open.bymadata.com.ar` simplemente
no contesta. Salir de ese estado lleva rato, y cada reintento lo renueva.

Tres defensas, en capas:

1. **Cache del CDN.** El endpoint manda `s-maxage`, y el cliente **no** pide con
   `no-store`: si lo hiciera, cada refresco de cada pestaña saltearía el cache y
   dispararía la función.
2. **Cache en el proceso** (`src/lib/cache.ts`). Los paneles se retienen 15 s y
   los cierres 15 min, con deduplicación de pedidos en vuelo. En la rama de
   cierre una vuelta completa son 13 pedidos: sin esto, uno por refresco.
3. **Cortacircuitos.** Tras un fallo, esa clave queda en pausa 45 s y los
   pedidos fallan rápido sin tocar la red.

Medido: primera vuelta 24 pedidos, las dos siguientes 0.

Antes de ese bloqueo hay un freno más suave: un **503 inmediato**. Medido el
01/10/2026, una tanda de treinta series de cierre seguidas pasa entera y la
siguiente pierde siete u ocho papeles. El breakeven pide las dos curvas,
cuarenta series, y salía calculado sin tres o cuatro papeles. Por eso las
series se piden con un respiro entre tandas y, ante un fallo, se espera y se
vuelve a pedir hasta tres veces, con esperas crecientes. Bajo el mismo
castigo, el código anterior traía entre 20 y 24 de los 29 papeles CER y éste
los 29. Si aun así falta alguno, el breakeven lo avisa en `warnings` y la
respuesta se retiene un minuto en el CDN en vez de diez.

### Mercado abierto y mercado cerrado

Fuera del horario de rueda BYMA **no deja de responder**: devuelve el panel
completo con todos los campos en cero, cierre anterior incluido. Un panel
ceroteado no significa "no operó", significa "no hay rueda abierta".

Por eso el endpoint tiene dos ramas, y `session` en la respuesta dice cuál se
usó:

| `session` | de dónde sale el precio |
|---|---|
| `intradiaria` | panel, dentro del horario de rueda |
| `cierre` | panel fuera de horario, o serie histórica si BYMA ya rotó el panel |

El panel manda mientras tenga datos, esté el mercado abierto o cerrado: es la
única fuente que trae el **volumen efectivo** de la rueda. BYMA lo conserva
horas después del cierre y después rota a la sesión siguiente, a una hora
que varía (el 13/10/2026 a las 21:00 estaba completo; el 14/10 a las 20:17
ya no).

**La rotación no es instantánea.** A mitad de camino el panel viene a
medias: el 14/10/2026 a las 20:17 `public-bonds` traía 22 filas, TTD26 entre
ellas con precio, y `lebacs` todo en cero. Antes bastaba un papel con precio
para usar el panel, y esa noche la curva TAMAR salió con un solo papel y la
CER sin ocho. Ahora el panel vale sólo si trae con precio al 75% de los
papeles vigentes de la curva (un papel que no operó igual trae el cierre
anterior, así que en una rueda normal están todos); si no, se usa la serie
histórica. La serie puede no tener todavía la rueda del día: la curva sale
completa, con el cierre anterior y su fecha.

La etiqueta de sesión sale del horario de rueda, no de si hay datos, y se lee
con el **reloj visible** — hora de plaza menos el retraso del feed — porque
toda la pantalla vive corrida hacia atrás. A las 17:05 reales la foto es de las
16:45 y el mercado sigue operando en lo que se ve: los precios cambian hasta
las 17:20 reales, cuando el feed termina de publicar la última media hora.

| hora real | reloj en pantalla | estado |
|---|---|---|
| 10:55 | 10:35 | cerrada |
| 11:25 | 11:05 | en curso |
| 17:05 | 16:45 | en curso |
| 17:19 | 16:59 | en curso |
| 17:21 | 17:01 | cerrada |

La serie histórica sólo trae volumen nominal, así que en esa rama el monto
efectivo se reconstruye con el precio de cierre. En el panel la identidad
`nominal × VWAP / 100 = volumeAmount` es exacta al peso; la única aproximación
es usar el cierre en lugar del VWAP, medida en 0,05% contra un error del 30%
si se mostrara el nominal.

No hay un tercer estado: o se sabe de cuándo es el precio, o no hay respuesta.

Con el mercado cerrado, **la rueda de referencia no es hoy**: es la última con
datos. La liquidación T+1 y el conteo de días cuelgan de esa fecha, no del
calendario, así que los rendimientos son los que corresponden a ese cierre.
Cada instrumento informa además su `priceDate` y su `priceBasis`.

## Calidad del dato

Ningún instrumento se descarta en silencio. Un papel con problemas se devuelve
igual, marcado, y el frontend decide si lo atenúa u oculta.

| flag | criterio |
|---|---|
| `NO_TRADES_TODAY` | no operó; se usa el cierre anterior y `priceBasis` lo declara |
| `THIN_VOLUME` | menos de 10 operaciones en la rueda |
| `MATURED` | vence antes o el mismo día de la liquidación |
| `MATURITY_MISMATCH` | el vencimiento de la fuente no coincide con el de la referencia |
| `STALE_PRICE` | está en la referencia pero la fuente no lo devolvió |
| `MISSING_REFERENCE` | hay precio pero no se pudo calcular el rendimiento |

Los instrumentos marcados quedan **excluidos de la regresión** de la curva: un
papel sin operar no puede deformar la curva de todos los demás.

## Altas y bajas automáticas

El universo vigente se arma en cada request; la referencia versionada es la
base y el lugar de los overrides manuales, no una lista cerrada.

Las especies que el usuario no quiere en ninguna curva están en
`src/lib/universes/excluidos.ts`, con el motivo: no se miran ni en el
request ni en el refresco de la referencia. Hoy, TVSJ1 (no es del Tesoro:
BYMA no tiene su ficha, nunca operó y no figura en A3).

**Bajas.** Una especie cuyo vencimiento ya pasó sale sola. El día que S31G6
liquide deja de existir para la curva sin que nadie toque nada.

**Altas.** Un ticker que aparece en el panel de BYMA, tiene forma de especie
del universo y vencimiento futuro se resuelve contra su ficha técnica y entra
con todas las funciones. Hay un tope de 4 fichas por request para no castigar
a la fuente si aparecen varias juntas.

Las fichas se cachean 24 h **cuando traen datos**, y sólo 10 minutos cuando
vienen vacías. La distinción importa: una letra recién licitada puede empezar
a cotizar antes de que su ficha esté publicada, y cachear ese vacío un día
entero la dejaría fuera de la curva hasta el día siguiente aunque la
publicaran diez minutos después.

**Sin ficha todavía.** BYMA tarda días en publicar la ficha de una letra
recién emitida, y la letra opera desde el primer día. Mientras falte, la
ficha se arma con lo que publica la Secretaría de Finanzas
(`fichaDeLicitacion` en `src/lib/sources/finanzas.ts`):

- el **resultado** de la licitación escribe el ticker junto a la
  denominación: "… CON VENCIMIENTO 16 DE FEBRERO DE 2027 (S16F7 - nueva)".
  Si sólo dice "(nueva)", como M30A7 el 11/11/2026, se deduce del ticker
  (tipo por la primera letra, vencimiento por día, mes y año) siempre que
  haya una sola candidata;
- el **llamado** de esa licitación (o la página de la conversión) trae la
  fecha de emisión de cada instrumento, o la de liquidación.

Se controla que el ticker diga el mismo vencimiento que la denominación y
que la emisión caiga a los pocos días de la licitación; si algo no cierra,
no hay ficha. La clasifican las mismas reglas que a una de BYMA, y la TEM de
una LECAP sale aparte de la licitación con su control contra la TIREA. Con
las letras del 30/11/2026, esto reproduce dato por dato lo que se había
cargado a mano.

**Condiciones de una TAMAR o un dólar linked nuevo.** Tampoco se cargan a
mano. El llamado escribe en la tabla de cada instrumento lo mismo que
después repite la resolución conjunta: para un dólar linked, qué A3500
paga ("…tercer día hábil previo a la fecha de pago") y con cuál se
suscribe; para una LETAMAR, la definición de la TAMAR (promedio desde diez
hábiles antes de la emisión hasta diez antes del vencimiento, 30/360,
capitalizable mensualmente). El margen sale de la columna "Margen de corte"
del resultado. `npm run refresh:condiciones` lo lee
(`src/lib/universes/condiciones-licitacion.ts`) y lo guarda en
`src/lib/reference/condiciones-licitacion.json`; lo corre `guardar-cierre`
dos veces por día hábil, así que una letra licitada el jueves se emite el
lunes con sus condiciones ya cargadas. No se supone nada: si el texto dice
otra cosa, o es un dual, no hay condiciones automáticas y el papel avisa
como antes. Lo cargado a mano desde la norma manda. Probado con M30A7,
M10Y7, D12M7 y D29E7: las condiciones leídas son idénticas a las cargadas
desde el Boletín Oficial, y la TIR y el tipo de cambio inicial salen iguales.

Un ticker que no tiene ficha y tampoco es una emisión reciente no genera
aviso: no se sabe ni de qué curva es. Lo que sí se controla es lo
contrario: el vigilante lee las últimas licitaciones y avisa si una
emisión nueva que es de alguna curva no está en ella al día hábil
siguiente a su emisión. Hasta el 30/11/2026 una letra sin ficha quedaba
afuera en silencio, y así faltaron S16F7, S16L7, D12M7 y M10Y7.

La clasificación vive en `src/lib/universes/tasa-fija-clasificador.ts` y la
usan tanto el script offline como el descubrimiento en caliente, para que una
emisión nueva no se clasifique distinto según quién la mire.

**Lo único que no se puede automatizar** es la TEM de emisión cuando BYMA no
la publica en la ficha — le pasa a una minoría, como `S13N6` y `S15S6`. Sin
ese dato no hay pago al vencimiento y por lo tanto no hay rendimiento. Esas
especies quedan fuera con un aviso explícito en `warnings` que dice qué
cargar y dónde: `MANUAL_ISSUE_TEM` en `tasa-fija-spec.ts`. Una TEM ya
resuelta (de la ficha, a mano o de la licitación) no se vuelve a perder en
el refresco: se conserva la anterior.

## Historia de las curvas

Cada curva se puede comparar con la de otro día: se elige una fecha en la
cabecera y la curva de esa rueda se dibuja debajo de la actual, punteada y
con los puntos huecos. Si la fecha no fue hábil, se toma la última rueda
anterior. Los papeles apagados en las fichas salen también de la curva vieja,
para que las dos se armen igual.

Junto con las fotos se guarda el breakeven de la rueda
(`public/historico/breakeven/`), una vez por rueda y nunca incompleto: es lo
que sirve el endpoint, y de paso deja su historia.

**De dónde sale.** Una foto por rueda y por curva en `public/historico/`
(`indice.json` y un archivo por día, unos 9 KB entre las dos curvas), con los
rendimientos ya calculados: la foto de un día es lo que la pantalla mostró ese
día. Son archivos estáticos que se piden sólo al elegir una fecha; la carga
normal de la página no cambia.

**Historia rehecha hasta octubre de 2024.** El 12/10/2026 se rehicieron
las tres curvas desde el 09/10/2024, el primer día que guardaba BYMA: 486
ruedas de tasa fija y CER y 478 de dólar linked. Los feriados de Estados
Unidos la TIR dólar linked se calcula con el dólar local de A3 (no hay
transferencia de contado); los pocos días sin ningún registro de cambios
en A3 (bancos cerrados con BYMA abierto, como el 24/12 o el 23/03/2026)
no tienen foto dólar linked. La curva TAMAR se rehizo el 14/10/2026 desde
el 16/04/2025, la emisión de la primera letra TAMAR con serie en BYMA: 351
ruedas (ver [TAMAR](tamar.md)).

- *Papeles vencidos.* BYMA borra la ficha al vencer, así que sus
  condiciones viven en `src/lib/reference/vencidos.json` con su fuente:
  fecha de emisión de la norma del Boletín Oficial, TEM de la ficha de
  emisión de A3. La fecha de alta de A3 no sirve como emisión (TZX28 se
  emitió el 01/02/2024 y A3 lo da de alta el 15/03), y la descripción del
  detalle diario de A3 trae a veces otra TEM (S17L6: 2,60% contra 2,16%).
  Todo se controló con los precios del papel: al acercarse el vencimiento
  convergen al pago final, y la combinación correcta da una tasa corta
  igual a la de las LECAP vecinas (0,01 a 0,07 pp de diferencia; la otra,
  0,07 a 0,35 pp). Una errata del Boletín corregida así: S10L5, que la
  norma da emitida el 18/01/2025 y fue el 18/06/2025.
- *Fuera:* los cuatro CER con cupón que vencieron en 2024-2025 (T2X5,
  T4X4, T4X5, T5X4), sin cronograma cargado.
- *La serie de BYMA está ajustada como un gráfico de acciones.* Cuando un
  bono paga renta o amortiza, los precios anteriores se multiplican por
  (P − D) / P (TX26 el 14/04/2025: BYMA 451, A3 1.922 cada 100). Se deshace
  sin otra fuente: `npm run historico:ajustes` calcula, del pago más
  reciente al más viejo, el factor (precio con derecho + D) / precio con
  derecho, con D del cronograma y el CER del pago, y deja
  `data/ajustes-byma.json`; la reconstrucción multiplica la serie de BYMA
  por esos factores. Verificado contra el precio sin ajustar de A3: TX26,
  TX28, DICP y DIP0 entre 0,01% y 0,1%; PARP y CUAP, que en A3 operan poco,
  hasta 1,8%. Los ocho CER con cupón están en todas las fotos. En algunos
  días de pago la TIR salta 1 a 1,4 pp (TX26 y TX28, mayo de 2025), más que
  un día normal: puede ser mercado o un residuo del ajuste.
- *Barras en cero.* BYMA publica cierre cero los días en que un papel
  existía y no operó. Se toma el último cierre real y el papel queda
  marcado como sin operar; antes de su primer cierre no está en la foto.
- *Lo que se ve raro y es mercado:* D31O5 cotizó entre 3% y 5% debajo del
  mayorista antes de las elecciones del 26/10/2025, y su TIR a pocos días
  da cientos por ciento anual.

**Cómo se llena.**

- `npm run historico:guardar` guarda la foto del último cierre. Lo corre
  GitHub Actions de lunes a viernes a las 18:00 (`guardar-cierre.yml`), que
  en la práctica larga con horas de demora, y otra vez a las 07:00 del día
  siguiente. Si BYMA todavía no tiene el cierre de la rueda (panel a medias
  y serie sin el día), esa curva queda para la corrida siguiente; una foto
  ya guardada no se pisa, y una curva rota no frena a las otras. El título
  del commit lleva la fecha de la rueda guardada.
- `npm run historico:reconstruir -- --desde=AAAA-MM-DD --hasta=AAAA-MM-DD`
  rehace días pasados con la serie histórica de BYMA. Baja primero la serie
  completa de cada papel, despacio y con reintentos, y después arma cada día
  sin tocar la red. No guarda un día si le falta el cierre de algún papel ni
  pisa una foto guardada al cierre, salvo con `--pisar`.

**Hasta dónde se puede ir.** BYMA guarda dos años de cierres y los borra de a
un día; lo guardado acá queda. El 09/10/2026 su ventana arrancaba el
09/10/2024.

**Resguardo de las series.** `npm run historico:resguardar` baja la serie
de cierres de todos los papeles de las tres curvas que vivieron en esos dos
años, vencidos incluidos, y la guarda en `data/series/`, unida con lo que
ya hubiera. BYMA no lista los papeles vencidos (la serie sigue, la ficha
no): el listado sale del detalle diario de renta fija de A3, que trae cada
papel negociado con su descripción, y queda en `data/papeles.json` con la
primera y última rueda en que se lo vio. Primera corrida, 09/10/2026: 138
papeles. S13S4 y S30S4 ya no tenían serie (vencieron en septiembre de
2024). Para reconstruir días en los que vivían papeles
que ya vencieron hace falta sumar sus condiciones a la referencia, porque
BYMA borra la ficha técnica de un papel vencido.

## Reserva: data912

El 13/11/2026 a la noche la API pública de BYMA (`open.bymadata.com.ar`) dejó
de aceptar conexiones desde todos lados, sin aviso. Desde el 20/11/2026,
si BYMA no responde, la rueda entera sale de data912 (`sources/data912.ts`):

- nunca se mezcla con BYMA en una misma curva, y el breakeven exige que las
  dos curvas sean de la misma fuente;
- la cabecera dice la fuente real (`source` de la respuesta) y las fotos
  guardadas con data912 lo anotan (`fuente`);
- data912 sólo da el último precio: con la rueda abierta, el de hoy; fuera de
  horario, el cierre de la última rueda. No sirve para el cierre de ayer con
  la rueda abierta ni para días pasados, y no tiene historia de las LECAP.

Al compararlo contra el último cierre de BYMA (13/11), estaban los 50 papeles
de las cuatro curvas, en las mismas unidades y con un movimiento razonable
para una semana.

BYMA tiene también la "API Market Data - Delay20" (snapshot con 20 minutos de
demora, sin homologación; `docs/BYMA_DELAY20_API.md`). Pide credenciales del
portal de BYMA, que se habilitan con una invitación por mail que todavía no
llegó. El cliente está escrito (`sources/byma-delay20.ts`, `npm run
probar:delay20`) pero no se usa: con las credenciales en `.env` se prueba, y
si cierra pasa a ser la fuente principal, con data912 de reserva.

## Mantenimiento

`npm run refresh:reference` regenera los archivos versionados. Ya no hace
falta para que aparezca una especie nueva —eso pasa solo— pero sirve para
consolidar la referencia y revisar la clasificación completa. Corre solo los
lunes y jueves desde GitHub Actions, y sube el cambio si lo hay.

Un CER nuevo que pague cupón aparece como "sin resolver" hasta que se carguen
sus condiciones en `CONDICIONES_CER`.

### El calendario: días sin rueda y días sin liquidación

Un feriado faltante corre la fecha de liquidación y mueve visiblemente la
tasa de los papeles cortos. Hay dos clases de días especiales:

- **Sin rueda** (feriados, el 31/12, fechas por decreto): no hay negociación
  ni liquidación.
- **Con negociación y sin liquidación** (el Día del Bancario, los no
  laborables turísticos, el 24/12): BYMA opera, los bancos no, y nada
  liquida ese día. El 6/11/2026 fue así; como el 9 y el 10 no hubo rueda
  (visita del Papa, Decreto 1103/26), lo operado a 24 horas el 5 y el 6
  liquidó el 11. Ese día tampoco hay mercado de cambios: sin mayorista de
  A3 no hay foto dólar linked (`public/historico/sin-foto.json`).

**Se mantiene solo.** `npm run refresh:calendario` lee el calendario
bursátil de la página de BYMA (`sources/byma-calendario.ts`; la tabla y sus
referencias: la que dice "con negociación" es sin liquidación, las demás
sin rueda) y lo guarda en `src/lib/reference/calendario.json`. Lo corre
`guardar-cierre.yml` antes de cada foto, dos veces por día hábil, y sube el
cambio sólo si cambió una fecha. `conventions.ts` suma esos días a su
lista base, y la liquidación T+1 saltea los días sin liquidación
(`esDiaDeLiquidacion`). El vigilante compara una vez por hora la página con
lo que sabe el proyecto y, si difieren, lo anota como mantenimiento.

La lista base de `conventions.ts` cubre los años cerrados (cruzando BYMA y
el BCRA) y los que vienen con la Ley 27.399, más el Jueves Santo y el
31/12, hasta 2030 (lo que piden los duales CER / TAMAR más largos). BYMA
publica sólo el año en curso, así que lo de años futuros sigue siendo a
mano: los trasladables que caen sábado o domingo pueden pasar al viernes
anterior o al lunes siguiente (Decreto 614/2025) y se cargan cuando sale la
resolución; faltan el 20/11/2027, el 17/06/2028, el 17/06/2029, el
17/08/2030 y el 12/10/2030.

Una especie nueva entra sola: con la ficha de BYMA o, mientras falte, con
el resultado y el llamado de su licitación (ver «Sin ficha todavía»). Lo
cargado en `reference/<curva>.json`, a mano o por el refresco, se conserva
mientras la ficha no aparezca.

**Los rezagos de los índices del BCRA cuentan hábiles bancarios**: un día
sin liquidación no cuenta (`restarDiasHabilesBancarios`). Vale para los
"diez días hábiles" del CER y de la TAMAR, el promedio de la TAMAR y el
A3500 de los dólar linked. Las normas no definen qué es un día hábil; se
verificó con el mercado (07/11/2026). TZXM6 venció el 31/03/2026 con el
23/03 en la ventana. Contando ese día, su pago salía del CER del 16/03:
215,17 por cada 100. Sin contarlo, del 13/03: 214,54. Los precios de sus
últimas ruedas (213,744 el 20/03, 213,93 el 25, 214,04 el 26 y 214,41 el
27) convergen a 214,54 a una tasa pareja de 23-25% anual; contra 215,17
daban de 62% a 266%. Los días sin liquidación de años que BYMA ya no
publica salen de cruzar sus ruedas con los días sin A3500 del BCRA: 2024
(6/11, 24/12) y 2025 (6/11, 21/11, 24/12). Ese cruce reproduce los tres de
2026 que BYMA sí publica.

La liquidación T+1, los días hábiles al vencimiento y la vigilancia de la
rueda siguen contando días de rueda.
