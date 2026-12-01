// Origen de datos Supabase (Postgres con RLS). Es el modo para el que se diseñó Faro: TODAS
// las consultas van firmadas con el access token del propio usuario, así que las políticas
// RLS de la base deciden qué filas ve. El asistente no puede enseñar nada que esa persona no
// viera entrando a la aplicación ella misma.
//
// Requiere:
//   - SUPABASE_URL y SUPABASE_ANON_KEY
//   - data/schema.json con { tabla: { kind, columns: { columna: tipo } } }
//   - la función faro_sql_consulta (ver docs/supabase.sql) para el filtro inteligente
//   - el rol del usuario en app_metadata.role ('admin' | 'gestor') y, si puede ver la
//     contabilidad, app_metadata.ve_contabilidad = true
import { existsSync, readFileSync } from 'node:fs'

import { DATA_DIR, SUPABASE_ANON_KEY, SUPABASE_URL } from '../config.mjs'

const { createClient } = await import('@supabase/supabase-js').catch(() => {
	throw new Error('FARO_DATOS=supabase necesita el paquete @supabase/supabase-js (npm install)')
})

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) throw new Error('FARO_DATOS=supabase necesita SUPABASE_URL y SUPABASE_ANON_KEY')

const clientePara = token =>
	createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
		auth: { persistSession: false, autoRefreshToken: false },
		global: { headers: { Authorization: `Bearer ${token}` } },
	})

// el rol se comprueba contra Supabase con el token del usuario, nunca con lo que diga el cuerpo
export const verificarUsuario = async token => {
	if (typeof token !== 'string' || !token) return null
	try {
		const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
			headers: { apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${token}` },
			signal: AbortSignal.timeout(10_000),
		})
		if (!r.ok) return null
		const u = await r.json()
		return {
			id: u.id,
			name: u.user_metadata?.full_name ?? u.email,
			role: u.app_metadata?.role ?? 'gestor',
			buzon: u.email,
			veContabilidad: u.app_metadata?.ve_contabilidad === true,
			token,
		}
	} catch {
		return null
	}
}

export const usuariosDemo = () => []

const RUTA_ESQUEMA = `${DATA_DIR}/schema.json`
let esquemaCache = null
export const esquema = () => {
	if (!esquemaCache) esquemaCache = existsSync(RUTA_ESQUEMA) ? JSON.parse(readFileSync(RUTA_ESQUEMA, 'utf8')) : {}
	return esquemaCache
}

export const consultarTabla = async (user, { tabla, columnas, filtros, orden, limite, soloContar }) => {
	const supabase = clientePara(user.token)
	const select = columnas?.length ? columnas.join(',') : '*'
	let query = soloContar
		? supabase.from(tabla).select(select, { count: 'exact', head: true })
		: supabase.from(tabla).select(select)
	for (const f of filtros ?? []) {
		query = f.operador === 'in' ? query.in(f.columna, Array.isArray(f.valor) ? f.valor : [f.valor]) : query[f.operador](f.columna, f.valor)
	}
	if (!soloContar) {
		if (orden?.columna) query = query.order(orden.columna, { ascending: !orden.descendente })
		query = query.limit(limite)
	}
	const { data, error, count } = await query
	if (error) return { error: error.message, detalle: error.hint ?? error.details ?? null }
	return soloContar ? { total: count } : { filas: data ?? [] }
}

export const consultaSql = async (user, sql) => {
	const { data, error } = await clientePara(user.token).rpc('faro_sql_consulta', { q: sql })
	if (error) return { error: error.message, detalle: error.hint ?? error.details ?? null }
	return { filas: Array.isArray(data) ? data : [] }
}

// en producción los términos los calcula la aplicación (que sabe quién es gestor y lee la
// tabla de propietarios con privilegios) y los manda en el cuerpo de la petición
export const terminosOcultos = async (_user, desdeLaApp) => (Array.isArray(desdeLaApp) ? desdeLaApp : [])
