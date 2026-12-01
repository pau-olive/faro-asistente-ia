// Punto único de acceso a los datos. Elige el origen con FARO_DATOS (sqlite | supabase); el
// resto de Faro no sabe cuál hay detrás.
import { DATOS } from '../config.mjs'

const origen = DATOS === 'supabase' ? await import('./supabase.mjs') : await import('./sqlite.mjs')

export const { verificarUsuario, usuariosDemo, esquema, consultarTabla, consultaSql, terminosOcultos } = origen
export const NOMBRE_ORIGEN = DATOS === 'supabase' ? 'supabase' : 'sqlite'
