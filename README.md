# HomeFlow

**Everything your home needs.** Compras, inventario y presupuesto de la casa en una sola app.
Designed by **TECHNO AREA**.

App: https://technoarea.github.io/homeflow/

## Qué hace
- **Inicio:** cuánto queda del presupuesto de la semana, qué falta y qué se acabó.
- **Compras:** lista compartida en tiempo real, agrupada por tienda. En la tienda se marca ✓ y se resta del presupuesto con impuesto. Si se pasan, el saldo sale en rojo y con signo menos. El precio del estante se corrige ahí mismo y queda en el historial.
- **Cocina:** cada producto con *Hay / Poco / Se acabó*. Poco y Se acabó lo mandan solos a la lista.
- **Escáner "Se acabó":** se escanea el código de barras del empaque vacío y el producto pasa a la lista. Los códigos nuevos se buscan en Open Food Facts y se enlazan a un producto.
- **Presupuesto:** gastos de la semana (estimado y confirmado) y cierre de semana. El inventario nunca se reinicia.
- **Sin internet:** todo se guarda en el teléfono y sube solo cuando vuelve la señal (cola con `op_id`, nunca se duplica).
- Español o inglés por persona. Intro de marca la primera vez que se abre la app cada día.

## Tecnología
- PWA estática (HTML y JS sin framework) en GitHub Pages. En el iPhone se instala desde Safari → Compartir → *Agregar a inicio*.
- Supabase: Postgres con RLS por hogar, Auth con correo y contraseña, y Realtime.
- `vendor/` trae supabase-js y ZXing empacados, para no depender de un CDN.

## Base de datos
En Supabase → SQL Editor, una sola vez:
1. `supabase/migrations/001_core.sql`: tablas, reglas de seguridad y funciones.
2. El archivo de datos del hogar, que es **privado** y no está en este repo.

## Seguridad
- En el frontend solo va la **Publishable key**. Los datos los protege RLS: sin una cuenta invitada al hogar no se ve nada.
- Aquí nunca van la Secret key, la service_role, la contraseña de la base, las llaves de OpenAI o USDA (esas van en *Edge Function secrets*) ni datos personales del hogar.

## HomeFlow 0.4 · Escáner y plan de comidas

- **Compras → Escanear producto** revisa el catálogo del hogar primero. Para un código nuevo, consulta [Open Food Facts](https://world.openfoodfacts.org/terms-of-use), muestra sus datos disponibles y pide confirmar. Se puede escribir el código o registrar el producto a mano.
- **Cocina → tocar un producto** permite registrar la cantidad medida y elegir su unidad. **Preparar cena con este ingrediente** usa el alimento elegido que figure en casa. **Plan de comidas** usa el inventario y la lista actual para hoy o siete días y muestra las compras estimadas y su efecto en el presupuesto. Las recetas aprobadas se conservan y las guardadas se pueden consultar sin conexión.
- Las recetas muestran una imagen ilustrativa cuando está disponible. La app genera la foto y guarda una copia privada asociada a esa versión de la receta.
- Las recetas calculan los valores por porción con la información disponible de Open Food Facts y [USDA FoodData Central, SR Legacy](https://fdc.nal.usda.gov/download-datasets/). Usa **Fichas nutricionales** en Compras o Cocina para consultar cualquier producto y editar los valores de su etiqueta. Los valores parciales llevan el número de ingredientes respaldados. Los datos e imágenes de Open Food Facts conservan su atribución.

En un proyecto existente, verifica que 002 esté aplicada. Revisa y aplica únicamente las migraciones pendientes en orden, incluidas `003_provider_credit_pause.sql` y `004_recipe_photo_storage.sql`, antes de desplegar `homeflow-intelligence` con la configuración incluida. Registra `OPENAI_API_KEY` en los secretos de Supabase. Para generar fotos con la API de imágenes, habilita el permiso de solicitudes de imágenes en la clave y configura `HF_ENABLE_RECIPE_PHOTOS=true` en Supabase. La función autentica la sesión y verifica la pertenencia al hogar antes de leer datos. Las generaciones requieren un período de crédito verificado en `hf_credit_periods`, donde el administrador registra el saldo y su vencimiento. Los importes están en millonésimas de dólar. Comprueba saldo, vencimiento y recarga desactivada antes de configurar el período, y reserva un margen para otros consumos. Un error de saldo de OpenAI pausa las generaciones del período; la reactivación requiere comprobación administrativa del crédito. La consulta de códigos no consume créditos de OpenAI.

Las pruebas de cantidades, abastecimiento y nutrición se pueden ejecutar con Node.js 22 o posterior usando `node --test tests/*.test.mjs`.
