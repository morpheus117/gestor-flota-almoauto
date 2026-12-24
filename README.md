# Gestor de Flota Almoauto

Aplicación web sencilla para la **administradora de la flota** del concesionario. Administra una flota de furgonetas Ford: reservas comunicadas verbalmente por los vendedores, entregas inmediatas y devolución física. No hay cuentas para vendedores.

## Qué ofrece

- Un **único usuario administrador** (controlado por la tabla `staff` y autenticado por Supabase Auth).
- Inventario flexible: matrícula/modelo, altas, cambios, retirada y reactivación. Importación opcional inicial de seis unidades.
- Vista de disponibilidad, reservas futuras, usos actuales, retrasos y turnos bloqueados.
- Reserva por vendedor y fecha/hora de inicio y fin; también opción de **reserva para ahora**, que requiere después pulsar **Iniciar uso**.
- Detección de conflictos previa en la interfaz **y garantizada en PostgreSQL** mediante exclusión GiST (incluida la concurrencia).
- Las reservas **nunca se inician automáticamente**: la administradora pulsa **Iniciar uso** para registrar la hora real de entrega.
- La administradora también **confirma manualmente la devolución**. Desde el inicio manual hasta la devolución, el vehículo permanece ocupado, aunque venza el fin previsto.
- Cancelación de reservas futuras; un turno que quedó bloqueado por la devolución anterior puede cancelarse aunque haya pasado su inicio.
- Registro de devoluciones y cancelaciones sin borrar el historial durante el uso normal; borrado explícito únicamente de cerrados con respaldo y confirmación.
- Horarios de Madrid (`Europe/Madrid`), con rechazo de horas inexistentes o ambiguas en cambios de horario.

## Estructura

```text
gestor-flota-almoauto/
├── index.html             Pantalla de acceso, flota y reservas
├── styles.css             Estilos responsive
├── app.js                 Supabase Auth, listados y acciones de administradora
├── logic.mjs              Fechas de Madrid, solapamientos, estados
├── config.js              URL y clave PUBLICABLE de Supabase (sin secretos)
├── vehicles.example.json  Seis vehículos de ejemplo; reemplazar antes de importar
├── sql/
│   └── schema.sql         Tablas, políticas RLS, control de concurrencia y funciones RPC
├── sql/upgrade-v4-manual-start.sql  Migración de inicio manual para instalaciones existentes
├── tests/
│   └── logic.test.mjs     Pruebas automáticas de lógica y fechas
├── .gitignore
├── .nojekyll
└── README.md
```

Tecnologías: HTML, CSS y JavaScript sin compilación, `@supabase/supabase-js` v2 desde CDN, Supabase PostgreSQL/Auth y GitHub Pages.

## Paso 1. Crear el proyecto Supabase

1. Abre <https://supabase.com/dashboard>, inicia sesión y crea un proyecto nuevo, por ejemplo `almoauto-flota`.
2. Define una contraseña **segura para la base de datos**, que **no** se pega nunca en esta aplicación.
3. En **SQL Editor**, solo en una base de datos nueva y vacía, ejecuta por separado el contenido completo de `sql/schema.sql`, después `sql/upgrade-v2-history.sql` y finalmente `sql/upgrade-v4-manual-start.sql`, en ese orden. No vuelvas a ejecutar `schema.sql` ni v2 sobre una instalación existente. Si ya está en v4, esta revisión no requiere migraciones.
4. Ve a **Authentication → Providers → Email** (la interfaz puede variar) y **desactiva el registro público** / `Allow new users to sign up`. Mantén habilitado el acceso por email y contraseña.
5. En **Authentication → Users**, crea de forma administrativa **una única usuaria** mediante *Add user*. Asigna su email y una contraseña fuerte. Marca email como confirmado si corresponde. No utilices cuentas personales de los vendedores.
6. Copia el **UUID** de esa usuaria (desde Authentication → Users). En **SQL Editor** ejecuta, sustituyendo el UUID y el nombre:

```sql
insert into public.staff (id, display_name)
values ('REEMPLAZAR-POR-UUID-DE-LA-USUARIA', 'Administradora de flota');
```

La tabla admite **una sola fila** de administradora. **No añadas contraseñas** a esta tabla.

7. En **Project Settings → API Keys** (o **Connect**), copia el **Project URL** y la **Publishable key** (empieza por `sb_publishable_`). Son datos pensados para el navegador, pero la seguridad depende de las reglas RLS y de las funciones del servidor. **No copies** ninguna `secret`, `service_role`, token personal de GitHub, contraseña de la BD o cadena de conexión.
8. Edita `config.js` y sustituye los dos valores de ejemplo por esos dos datos:

```js
export const SUPABASE_URL = 'https://ID-PROYECTO.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_...';
```

**Atención:** si la empresa exige que ni siquiera la página de acceso esté disponible públicamente, o que la herramienta no dependa de plataformas externas, pide aprobación de TI y utiliza un alojamiento con autenticación de red o SSO corporativo. GitHub Pages publica la interfaz en Internet aunque los datos estén protegidos por login.

## Paso 2. Importación inicial opcional de seis furgonetas

1. En tu equipo, crea una **copia** de `vehicles.example.json`, por ejemplo `mis-furgonetas.json`, fuera del repositorio.
2. Edita únicamente `plate` (matrícula) y `model` (modelo). Mantén seis elementos. Ejemplo de **formato**, no matrícula real:

```json
[
  { "plate": "0000 ABC", "model": "Ford Transit Custom" },
  { "plate": "1111 BCD", "model": "Ford Transit" },
  { "plate": "2222 CDF", "model": "Ford E-Transit" },
  { "plate": "3333 DFG", "model": "Ford Transit Courier" },
  { "plate": "4444 FGH", "model": "Ford Transit Connect" },
  { "plate": "5555 GHJ", "model": "Ford Tourneo Custom" }
]
```

3. Accede a la web como administradora. Cuando esté vacía, aparece la sección **Importación inicial opcional (seis furgonetas)**. Selecciona tu archivo local y pulsa **Importar flota**. La base de datos guarda los datos para futuros accesos.
4. **No publiques `mis-furgonetas.json` ni otros archivos con matrículas reales en GitHub.** El archivo `vehicles.example.json` incluido en este proyecto solo contiene `DEMO-01` a `DEMO-06`.

Si importas por error las matrículas de ejemplo, no podrás volver a importar encima. Antes de empezar a operar, corrige cada matrícula directamente en **Supabase → Table Editor → vehicles** con una sesión de propietario del proyecto.

## Paso 3. Probar localmente

Necesitas un navegador moderno y Python 3 (o cualquier servidor web estático). No hace falta Node.js para ejecutar la aplicación.

En una terminal, dentro de la carpeta:

```bash
python -m http.server 8000
```

Si Windows no reconoce `python`, prueba:

```powershell
py -m http.server 8000
```

Abre <http://localhost:8000>. **No abras `index.html` con doble clic (`file://`)**, porque los módulos JavaScript y la carga de archivos están diseñados para servirse por HTTP.

Inicia sesión con la cuenta administrativa y prueba una reserva, una segunda solapada (debe dar error), una cancelación, una entrega inmediata y una devolución manual.

Opcionalmente, con Node.js 22+ ejecuta los tests de lógica:

```bash
node --test tests/*.test.mjs
```

Estos tests verifican la lógica JavaScript; **no sustituyen una prueba de integración contra tu propia base de datos Supabase**.

## Paso 4. Crear el repositorio en GitHub

La cuenta de GitHub conectada es `morpheus117`. Como no hay un repositorio específico para la flota y la integración no permite crear repositorios nuevos directamente, crea uno desde la web:

1. Entra en <https://github.com/new>.
2. **Owner**: `morpheus117`.
3. **Repository name**: `gestor-flota-almoauto`.
4. **Visibility**: **Public** si quieres publicar con GitHub Pages gratuito. El **código y la página de acceso serán públicos**, pero las reservas y contraseñas permanecerán en Supabase con acceso restringido.
5. No selecciones README, `.gitignore` ni licencia automática: ya vienen en el paquete. Pulsa **Create repository**.

**Subida con Git** (recomendado; instala Git en <https://git-scm.com/downloads> si no lo tienes):

```bash
cd gestor-flota-almoauto
git init
git branch -M main
git add .
git commit -m "Primera version del gestor de flota"
git remote add origin https://github.com/morpheus117/gestor-flota-almoauto.git
git push -u origin main
```

GitHub te pedirá iniciar sesión con un método autorizado; **no pegues nunca contraseñas ni tokens en el chat**.

**Alternativa sin Git**: dentro del repositorio recién creado, usa **Add file → Upload files** y carga los archivos del proyecto, conservando las carpetas `sql/` y `tests/`. Pulsa **Commit changes**. Debe existir `index.html` en la raíz.

## Paso 5. Publicar con GitHub Pages

1. En <https://github.com/morpheus117/gestor-flota-almoauto>, abre **Settings → Pages**.
2. En **Build and deployment**, elige **Source: Deploy from a branch**.
3. **Branch**: `main`; **Folder**: `/(root)`; pulsa **Save**.
4. Comprueba el apartado **Actions** / Pages y la URL de publicación.
5. La dirección esperada, cuando GitHub termine la publicación, será:

   **https://morpheus117.github.io/gestor-flota-almoauto/**

6. En Supabase, revisa **Authentication → URL Configuration** y establece la URL de tu aplicación como **Site URL** si utilizas más adelante enlaces de recuperación de contraseña. El inicio de sesión con email y contraseña no necesita redirección OAuth.
7. Abre la dirección desde otro dispositivo, inicia sesión y verifica que ves las mismas reservas.

**Importante:** una URL esperada no significa que la aplicación ya esté publicada. Debes verificar que GitHub Pages muestre una publicación correcta y que Supabase esté configurado.

## Paso 6. Manual de uso de la administradora

**Recibir petición verbal:** solicita al vendedor nombre, furgoneta y fecha/hora de inicio y fin. Registra la solicitud en **Nueva reserva** y pulsa **Confirmar reserva**. Si hay solapamiento, aparecerá una alerta y no se guardará. La preferencia FIFO se aplica según el **orden de registro confirmado**; no existe un buzón de solicitudes verbales.

**Entregar al momento:** marca **Reservar con inicio previsto ahora**, elige vehículo, vendedor y fin previsto, confirma la reserva y a continuación pulsa **Iniciar uso**. La reserva por sí sola NO inicia el uso.

**Ver flota:** verde = disponible, azul = reservada futura, amarillo = inicio pendiente sin entrega, naranja = en uso confirmado manualmente, rojo = devolución retrasada o turno bloqueado.

**Cancelar:** una reserva futura se cancela con **Cancelar**. Si un turno previsto nunca pudo comenzar porque el vehículo anterior no se devolvió, se marca **Bloqueada** y también se puede cancelar.

**Devolución física:** cuando el vendedor confirme verbalmente que ha devuelto la furgoneta, verifica que esté en el concesionario y pulsa **Registrar devolución**. La reserva pasa al historial y la furgoneta queda libre **si no hay otra reserva pendiente**.

**Si vence la hora prevista:** si el inicio fue confirmado, el uso continúa como «En uso / Retrasada» hasta la devolución. Si no fue confirmado, sigue como «Inicio pendiente» y la administradora puede iniciar o cancelar. El reloj no activa ni libera vehículos.

**Actualizar:** se consulta la base de datos cada 30 segundos y siempre puedes pulsar **Actualizar**. El estado basado en la hora se recalcula cada 5 segundos mientras la pestaña está visible.

## Reglas y decisiones de negocio

- **No hay autoservicio**: los vendedores no crean usuarios ni reservas. La administradora introduce lo que le comunican verbalmente.
- **Inicio manual**: solo la pulsación de **Iniciar uso** registra una entrega con hora real del servidor y cambia el estado a «En uso». La hora prevista solo determina cuándo se puede iniciar y cuándo mostrar un aviso.
- **Final manual**: la hora de fin es estimada y sirve para detectar retrasos; solo la devolución cierra el uso.
- **Solapamientos**: se prohíben en PostgreSQL para toda reserva abierta, incluso con peticiones concurrentes. Los intervalos son `[inicio, fin)`; dos intervalos contiguos son válidos.
- **Turnos encadenados**: si el anterior no se devuelve o sigue pendiente de inicio, el siguiente se muestra **Bloqueada** cuando llega su hora. Al resolver el primero, el segundo queda **Inicio pendiente**, nunca se inicia automáticamente.
- **No se crean reservas nuevas mientras una furgoneta esté en uso confirmado**, aunque sean de fechas posteriores. Las reservas aún sin iniciar bloquean su franja programada; los turnos pendientes antiguos deben resolverse antes de iniciar uno posterior.
- **FIFO**: la primera solicitud que la base de datos confirme gana en caso de concurrencia; los mensajes verbales previos no tienen una marca de tiempo verificable. La administradora debe introducirlos en orden de recepción.
- **Cancelación**: nunca borra datos; cualquier reserva sin inicio confirmado puede cancelarse aunque la hora prevista ya haya pasado. Una vez iniciado el uso, solo se permite la devolución.
- **Duración máxima**: 30 días por reserva para reducir errores de introducción; se puede ampliar modificando validaciones de `app.js` y `sql/schema.sql`.
- **Hora de Madrid**: las fechas se guardan en UTC y se muestran como `Europe/Madrid`; las horas DST imposibles o ambiguas son rechazadas.

## Seguridad, costes y mantenimiento

- El repositorio público y GitHub Pages exponen archivos **estáticos**, como `index.html`, `styles.css`, `app.js`, `config.js`. Eso es normal. Ni la tabla de reservas ni los datos del personal se incluyen en esos archivos.
- Las **claves publishable** pueden ser públicas **solo** porque las tablas usan **Row Level Security** y las operaciones pasan por funciones verificadas. **Nunca** incluyas `secret`, `service_role`, contraseñas, cadenas de conexión, tokens ni matrículas reales en el repositorio público.
- Supabase Auth exige inicio de sesión y la base de datos verifica que la usuaria pertenezca a la única fila de `staff`.
- GitHub Pages ofrece alojamiento gratuito para sitios públicos; Supabase Free está sujeto a límites y puede pausar proyectos con inactividad. Comprueba su política y necesidad de continuidad antes de usarlo como herramienta operativa esencial.
- Para un uso empresarial continuo, define una política de **copias de seguridad**, recuperación, gestión de credenciales, tratamiento de datos de empleados (RGPD) y aprobación del departamento de TI.
- No se utiliza el logotipo oficial de Ford ni el del concesionario: se muestra un símbolo tipográfico "A" en tonos azules para no presuponer licencias. Para utilizar logotipos reales, solicita aprobación escrita a marketing/identidad corporativa y comprueba la autorización de marca; sustitúyelos por un SVG aprobado si procede.

## Solución de problemas

| Síntoma | Qué revisar |
|---|---|
| `Configuración pendiente` | Sustituye la URL y publishable key en `config.js` |
| Login válido, pero “no autorizado” | La usuaria debe tener su UUID en `public.staff` |
| Error `relation does not exist` | Ejecuta `sql/schema.sql` en el proyecto Supabase correcto |
| Un vehículo no se deja reservar | Comprueba si hay solapamiento o una devolución manual pendiente |
| GitHub Pages muestra 404 | Revisa que `index.html` esté en raíz y Pages publique `main/(root)` |
| Horarios incorrectos | Todos los formularios se muestran en Madrid; comprueba el contenido de los campos, sobre todo el cambio de hora |
| El proyecto Supabase está pausado | Restáuralo desde el panel de Supabase o evalúa un plan con garantía de disponibilidad |

## Limitaciones conocidas

- Se trata de un MVP operativo para una sola persona, no de un sistema de gestión de flota con inspección, kilómetros, incidencias, mantenimientos, auditoría exhaustiva, notificaciones o GPS.
- No hay edición de reservas confirmadas; para corregir una futura, cancélala y créala de nuevo.
- En v4 y posteriores no existe inicio automático. Si una reserva pendiente nunca se entrega, se cancela; no se registra una entrega ni devolución ficticia.
- La aplicación depende de Internet y del estado de Supabase. Si es un proceso crítico para el concesionario, considera un proveedor de pago o despliegue bajo infraestructura corporativa.


## Actualización v2 — fotos, devoluciones anticipadas e histórico íntegro

**Ya aplicada en el proyecto Supabase conectado**: `sql/upgrade-v2-history.sql`.
Al crear otra base de datos desde cero, ejecuta `sql/schema.sql`, después `sql/upgrade-v2-history.sql` y finalmente `sql/upgrade-v4-manual-start.sql`.
Esta segunda consulta añade campos y funciones sin borrar el histórico.

### Fotografías de los modelos

Cada tarjeta muestra una foto ilustrativa desde Wikimedia Commons. No se afirma que la
imagen corresponda exactamente a la unidad, versión, equipamiento o año real del concesionario.
Los créditos aparecen sobre cada foto con enlace al fichero y su licencia CC BY-SA.
Las fotografías se cargan de forma diferida desde Commons, así que requieren conexión a Internet.
Es posible sustituirlas posteriormente por fotografías propias autorizadas, modificando
`MODEL_PHOTOS` en `app.js`. No se usa un logotipo oficial de Ford.

### Entrega y devolución

- **Desde v4** el estado «En uso» se muestra solo si se confirma manualmente la entrega; nunca se activa al llegar el inicio previsto.
- La administradora debe pulsar **Iniciar uso** para registrar la hora real en que confirma físicamente la entrega.
- Cuando un vendedor confirma verbalmente la devolución, la administradora pulsa
  **Devolución anticipada** antes del fin programado o **Registrar devolución** después.
- Se guarda la hora real del servidor, quién cerró el uso y observaciones opcionales
  (hasta 1.000 caracteres). La hora de fin prevista queda intacta.
- **No se libera automáticamente** al vencer el fin previsto. Una reserva posterior
  solo podrá empezar cuando se devuelva la anterior.

### Histórico y búsqueda de incidentes

- Todos los registros, sin límite de 80, permanecen en la tabla `bookings`, incluyendo
  cancelaciones. El panel tiene filtros por furgoneta, vendedor y fechas de inicio previsto,
  con paginación de 50 registros.
- Se puede exportar a CSV el histórico completo respetando los filtros actuales.
  No publiques ni envíes este archivo fuera de los canales autorizados del concesionario:
  contiene nombres, matrículas y horas de trabajo.
- La sección **¿Quién tenía la furgoneta?** permite seleccionar una matrícula y una
  fecha/hora concreta en Madrid y obtener los vendedores vinculados a un uso en ese instante.
  Señala expresamente cuándo la entrega se confirmó físicamente y cuándo se trata solo
  de una planificación no verificada.
- `booking_events` conserva eventos `registered`, `handed_over`, `returned`,
  `cancelled` con fecha de evento, operador y copia del vendedor, matrícula y modelo.
  Las operaciones ordinarias de la aplicación no pueden borrar ni modificar esos eventos; la única excepción es el borrado v7 explícito de préstamos cerrados con respaldo verificado.
  existe política RLS de lectura solo para la administradora.
- **Registros históricos anteriores a v2:** se conservan; no se inventa una fecha de
  entrega física que nunca fue registrada. Un dato planificado no es prueba de conducción.

### Seguridad y límites

Este histórico identifica al **vendedor responsable registrado**, no necesariamente al
conductor material ni la titularidad de responsabilidad legal. Para trazabilidad de una
incidencia importante, conserva también los documentos firmados y los protocolos internos.
Revisa con protección de datos de la empresa la base jurídica, control de acceso, plazo de
retención, copias de seguridad y políticas de respuesta a incidentes. GitHub Pages es público,
pero las reservas están protegidas por login/RLS de Supabase.

### Comprobación automática

GitHub Actions ejecuta `node --check app.js`, `node --check logic.mjs` y las pruebas
con `node --test tests/*.test.mjs` cada vez que se publica un cambio. Es una
comprobación de sintaxis y lógica; hay que verificar la interfaz manualmente con una
cuenta administrativa antes del uso de producción.


## Actualización v3: filtro de matrículas, miniaturas y marca Ford (08/12/2026)

- En **Histórico completo**, el selector muestra como opción inicial **Todas las furgonetas**,
  seguida de las **matrículas individuales ordenadas**. Al elegir una, se refresca
  el historial automáticamente (sin necesidad de pulsar «Buscar»).
  La opción Todas elimina únicamente ese filtro, conservando el resto de criterios.
  El refresco de reloj ya no reconstruye el selector, así que no interrumpe la selección.
  Los vehículos inactivos también aparecen para consultar usos antiguos.
- Las tarjetas de **Estado de la flota** incorporan una miniatura ilustrativa de cada
  modelo, junto a matrícula y modelo. Se usan URLs estáticas de los archivos
  originales de Wikimedia Commons, con atribución visible y enlace al archivo
  y su licencia **CC BY-SA 4.0**. No son las unidades reales del concesionario.
  El diseño utiliza `object-fit: cover` (recorte de visualización).
  Si una imagen no carga, aparece el icono de furgoneta en su lugar.
- Para evitar parpadeos y peticiones repetidas, las imágenes no se vuelven a renderizar
  en cada actualización del reloj, salvo cuando cambia el contenido de la flota.

### Uso del logotipo Ford: se requiere aprobación expresa

El repositorio contiene preparada la imagen ovalada clásica
[Ford logo flat.svg](https://commons.wikimedia.org/wiki/File:Ford_logo_flat.svg).
Wikimedia Commons la identifica como **dominio público a efectos de copyright**
por tratarse de un logotipo de formas/texto simples, pero también avisa que
está sujeta a **derechos marcarios**. Ford indica que la reproducción de sus
marcas requiere permiso, incluso si la aplicación es interna.
Ver [Ford Global Brand Licensing](https://www.fordbrandlicensing.com/Apply).

Por ello, la aplicación mantiene el identificador de Almoauto
hasta que la dirección del concesionario o su responsable de marca confirme
que la autorización/convenio oficial de concesionario **cubre este uso concreto**.
Cuando exista esa confirmación, edita `config.js`:

```js
export const FORD_LOGO_APPROVED = true;
```

Al activar el valor, la cabecera mostrará el logotipo. La mera disponibilidad
del archivo en Commons **no** constituye una autorización de Ford.
Si el permiso exige usar un recurso gráfico concreto proporcionado por la marca,
sustituye la URL del SVG en `index.html` por el recurso oficial aprobado.
La web publicada es pública aunque esté protegida la base de datos con acceso.

### Verificación

GitHub Actions ejecuta los tests de la lógica y la generación de opciones del
selector `vehicleChoices`; comprueba también la sintaxis de JavaScript.


## Actualización v4 — Inicio del uso exclusivamente manual (13/12/2026)

**Regla operativa:** crear una reserva NO equivale a entregar una furgoneta. El paso a «En uso»
se realiza únicamente cuando la administradora pulsa **Iniciar uso** y confirma la entrega física.

1. **Reservada:** inicio previsto futuro. Se puede cancelar.
2. **Inicio pendiente:** ha llegado la hora de inicio y aún no se ha entregado. Se genera un
   aviso visible al abrir el panel, después de cada cambio y en las actualizaciones del reloj.
   La administradora puede pulsar **Iniciar uso** o **Cancelar**. Aunque venza el fin,
   **nunca** se convertirá automáticamente en «En uso».
3. **En uso:** se registró la entrega manual y su hora real en `handed_over_at`. La
   devolución también es manual, incluso si se realiza antes del fin programado.
4. **Bloqueada:** un turno posterior ha vencido pero hay otro turno anterior por resolver
   o una entrega física anterior aún abierta. No se permite iniciar dos usos simultáneos
   de la misma furgoneta.
5. **Reserva para ahora:** se registra como reserva pendiente; **no** ejecuta automáticamente
   la entrega. Después de guardar hay que pulsar **Iniciar uso**.

### Aplicar a un proyecto existente

En Supabase SQL Editor ejecuta una sola vez `sql/upgrade-v4-manual-start.sql`, después
de las migraciones anteriores. **La migración v4 ya se aplicó al proyecto conectado
`almoauto-flota`**. Para una instalación nueva, ejecuta `schema.sql`, `upgrade-v2-history.sql`
y `upgrade-v4-manual-start.sql` por este orden. El despliegue web usa los archivos de
la rama `main` en GitHub Pages (si está activado).

La migración conserva todas las reservas y eventos históricos sin reescribir horas,
incluye un índice único para impedir dos entregas activas de la misma matrícula,
y exige el inicio manual antes de permitir una devolución. La consulta de incidentes
distingue entre **uso físico confirmado** y una simple **reserva planificada**.

**Compatibilidad histórica:** las reservas cerradas antes de v4 sin marca de entrega no
se alteran ni pasan a ser entregas «confirmadas». Si al adoptar esta versión existiesen
reservas abiertas antiguas que figuraban «En uso» solo por haber vencido su inicio,
la administradora debe comprobar físicamente si se entregaron y luego pulsar **Iniciar uso**
o cancelar según corresponda. Nunca se inventa una entrega retroactiva.

**Pruebas:** `node --test tests/*.test.mjs`, además de los chequeos de sintaxis
del flujo GitHub Actions. Las pruebas unitarias no reemplazan una comprobación
manual en la aplicación conectada a Supabase.

## v5 — Claridad operativa y consistencia
- La última consulta solo cambia cuando se obtienen todos los datos de operaciones; ante un error se conservan los datos anteriores con aviso y se bloquean escrituras hasta actualizar. No se muestran como disponibles vehículos inactivos.
- Las filas de reservas se conservan si no cambia su contenido y se deshabilitan las acciones simultáneas. Se preserva la regla de inicio/devolución manual y la prohibición de nuevas reservas durante un uso confirmado.
- El histórico usa filtros aplicados y orden estable; el CSV congela esos filtros al comenzar. Las consultas antiguas no pueden sobrescribir resultados más recientes. Se distinguen reservas, usos, retrasos y devoluciones.
- Ajustes responsive y foco visible; no se modifica la base de datos ni los datos históricos.

- v5.1: el resumen de atención diferencia retrasos de usos confirmados, inicios pendientes y turnos bloqueados; tras una escritura se espera una consulta posterior incluso si ya había otra en curso. Los resultados históricos fallidos dejan de mostrarse como vigentes.

- v5.2: importación inicial protegida de clics simultáneos; diferencia 0 (ya inicializada) de 6 (correctamente importada), sin alterar la función SQL.

## v6 — Auditoría Muse
- Las reservas abiertas se consultan mediante cursor fecha/ID y total exacto, sin truncar 1.000 filas; discrepancias/error mantienen la última vista y bloquean escrituras. El histórico mantiene una consulta completa en memoria con el mismo criterio de paginación y snapshots registrados de matrícula/modelo/vendedor; faltantes explícitos, no inventados. CSV exporta esa consulta verificada. El filtro matrícula no aplica los demás campos aún pendientes. Búsqueda LIKE literal, sensible a acentos (insensible a mayúsculas).
- Cierre local invalida solicitudes y vacía resultados, opciones y datos sensibles incluso al recibir SIGNED_OUT; se impide cierre voluntario mientras una escritura está en curso. Los fallos del cierre remoto se comunican sin afirmar éxito.
- Libres ahora incluye reservas futuras; los inventarios inactivos con reservas abiertas se muestran como excepciones para resolución manual. Etiquetas accesibles, encabezados de tabla, alertas estables y textos legibles. No se solicita logotipo Ford hasta aprobación; módulos y CSS versionados, sin handlers inline de imagen. Sin cambio de regla de negocio, esquema o datos.

La flota se refresca automáticamente; el histórico muestra su hora de consulta y se reconstruye al buscar, actualizar manualmente y tras operaciones confirmadas. La navegación y exportación usan esa misma colección con identidad histórica. La consulta en varias páginas detecta discrepancias de conteo y duplicados, pero no es una transacción SQL de snapshot MVCC.

Histórico: se exige acotar consultas de más de 20.000 registros mediante filtros; no se trunca ni se bloquean escrituras por ese límite. Las reservas abiertas no usan ese límite. El filtro por vehículo se refiere a su identidad interna, aunque la matrícula actual haya cambiado.

Si hubo varias páginas, se comprueba además el conteo global final. No se afirma aislamiento transaccional: cambios simultáneos de igual cardinalidad o de campos no necesariamente son detectables por el cliente; el servidor sigue imponiendo las reglas de concurrencia y la vista etiqueta la hora de consulta.

Autenticación: una respuesta explícita HTTP 401 o JWT expirado invalida y oculta los datos, no se confunde con fallo de red. La pestaña conserva una marca de cierre local en sessionStorage hasta un login voluntario autorizado; al recargar la misma pestaña no se reabre automáticamente una sesión cuyo cierre remoto no se confirmó. La marca no garantiza revocación del token en el servidor ni se comparte entre pestañas; si falla el cierre remoto, cierra las demás pestañas y vuelve a acceder para reintentar. Las consultas antiguas comprueban su sesión antes de cada nueva página. Los resultados históricos se ocultan mientras se consulta el nuevo filtro.

**CI SQL (P1.2):** `tests/sql-ci.sh` se ejecuta en PostgreSQL 16 desechable con stubs de autenticación y datos ficticios. Verifica una instalación nueva v1→v2→v4 y la reaplicación de solo v4 preservando reservas y eventos, además de RLS, RPCs, bloqueo y concurrencia. No ejecutar este runner en producción; no modifica ni depende del Supabase real. `checks.yml` usa permisos `contents: read`.

**Aceptación visual:** el trabajo `browser` de CI abre Chromium a 1280 y 390 píxeles, usa un servidor local y un cliente Supabase simulado sin conexión al servicio real. Verifica post-login, alertas, filtros/snapshots, ausencia de desbordamiento de página, accesibilidad y cierre de sesión; no acredita el flujo real de producción.

## v7 — Inventario flexible y borrado deliberado de histórico cerrado

- La administradora puede añadir unidades sin límite fijo de seis, modificar matrícula/modelo, retirar (desactivar) y reactivar. Retirar no elimina la fila ni el histórico, y se rechaza mientras tenga reservas abiertas. Las reservas y eventos mantienen el identificador de vehículo; la identidad registrada históricamente no cambia al editar el inventario. La importación antigua de seis unidades es opcional y solo para flota vacía.
- La zona de peligro elimina únicamente reservas cerradas (devueltas o canceladas) y sus eventos asociados, sin afectar a reservas abiertas ni vehículos. Al generar respaldo se obtiene la colección completa, independiente de filtros y del límite de 20.000 del histórico de consulta. El CSV incluye una fila de metadatos de copia y una fila por reserva/evento con sus campos y JSON completo. Guárdalo en ubicación autorizada y segura: puede contener datos personales.
- Borrado requiere copia generada de la última consulta, confirmación de que el CSV se guardó y se puede abrir, frase exacta BORRAR HISTÓRICO y confirmación final. La aplicación no puede verificar el archivo en el sistema operativo. Si el servidor detecta cambios desde el respaldo o hay error, exige una copia nueva; el identificador de integridad no se guarda persistentemente ni se incluye en el CSV. No hay borrado automático.
- Las nuevas acciones se habilitan únicamente si el servidor autenticado declara explícitamente versión 7 y capacidad correspondiente mediante `fleet_admin_capabilities()`. Si el backend todavía no dispone de la migración, se muestran no disponibles; las reservas anteriores funcionan igual. No se toca la base de datos de producción desde pruebas de UI.

Las cancelaciones cerradas se incluyen en el borrado incluso si su inicio previsto fuera futuro; las reservas futuras que sigan abiertas no se eliminan. La copia mantiene identificadores de eventos bigint como texto decimal cuando el servidor los devuelve así; se rechazan números fuera del intervalo entero seguro de JavaScript.

Retirar equivale a eliminar la unidad de la flota activa sin borrar la fila de inventario ni sus referencias. El inventario se consulta por cursor UUID y conteos verificados, sin límite implícito de 1.000 filas; el orden de matrícula se aplica después de obtener el conjunto. El respaldo completo se rechaza sin truncar si supera 10.000 reservas cerradas, 40.000 eventos o 10 MB: el borrado no se habilita y se requiere un procedimiento específico de respaldo integral autorizado.

**Activación del backend v7:** la migración `sql/upgrade-v7-fleet-admin.sql` agrega las RPC y un registro privado mínimo de purgas; no altera ni elimina datos de inventario o préstamos al instalarla. En una instalación nueva ejecutar v1→v2→v4 y, solo para activar estas nuevas funciones, v7. En una instalación v4 existente no repetir v1/v2: aplicar únicamente v7 tras autorización expresa del propietario. Las pruebas SQL se realizan en `almoauto_ci` desechable y cubren permisos, alta/edición/retirada/reactivación, snapshots, integridad del respaldo, concurrencia, confirmación y purga cerrada transaccional, incluidos IDs bigint exactos, rollback y límite de tamaño. El navegador no puede probar que el archivo se haya guardado: la confirmación de la administradora es necesaria. Antes de borrar, conservar el CSV conforme a la política interna; no se incluye un restaurador automático (la operación es irreversible en la aplicación).
