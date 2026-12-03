// Configuración pública. La Publishable key PUEDE estar aquí: los datos los protege RLS en Supabase.
// NUNCA poner aquí la Secret key, la service_role, la contraseña de la base ni llaves de OpenAI/USDA.
export const SUPABASE_URL = 'https://weatlbskordmajgbvfvb.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_2eHMPm4h1tBTvtrWLUHZ4Q_VjQCXV48';
export const APP_VERSION = '0.4.0';
// Librerías empacadas dentro del repo (vendor/), así la app no depende de un CDN y abre sin internet.
