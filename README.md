# HomeFlow

**Everything your home needs.** Compras, inventario y presupuesto de la casa en una sola app.
Designed by **TECHNO AREA**.

App: https://technoarea.github.io/homeflow/

## Qué hace (v0.1 · Fase 1)
- **Inicio:** cuánto queda del presupuesto de la semana, qué falta y qué se acabó.
- **Compras:** lista compartida en tiempo real, agrupada por tienda. En la tienda se marca ✓ y se resta del presupuesto con impuesto. Si se pasan, el saldo sale en rojo. El precio del estante se corrige ahí mismo y queda en el historial.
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
