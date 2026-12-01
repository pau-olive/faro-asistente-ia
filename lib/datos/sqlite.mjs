// Origen de datos SQLite (modo demo). Emula lo que en producción hacen las RLS de Postgres:
// cada consulta se ejecuta con las filas que el usuario puede ver, y nada más.
//
// El truco: un CTE con el mismo nombre que una tabla la «tapa» dentro de la consulta. Antes de
// ejecutar nada se antepone, por ejemplo,
//     WITH clientes AS (SELECT * FROM main.clientes WHERE gestor_id = 'u-gestor-jorge'), ...
// y a partir de ahí cualquier SELECT que mencione `clientes` (las de query_table y también el
// SQL libre que escribe el modelo en el filtro inteligente) solo ve las filas de ese gestor.
// Para que no se pueda rodear, el SQL libre no puede nombrar `main.`, `temp.` ni `sqlite_`, va
// en una conexión de solo lectura y solo admite UNA sentencia SELECT/WITH.
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

import { SQLITE_PATH } from '../config.mjs'

let db = null
const conexion = () => {
	if (db) return db
	if (!existsSync(SQLITE_PATH)) {
		throw new Error(`No existe ${SQLITE_PATH}. Genera la base de demo con: npm run seed`)
	}
	db = new DatabaseSync(SQLITE_PATH, { readOnly: true })
	return db
}

// en la demo el «token» identifica a un usuario de la tabla usuarios: demo:<id>.
// Solo sirve para enseñar el producto; en producción el token es el JWT del usuario.
export const verificarUsuario = async token => {
	const m = typeof token === 'string' ? token.match(/^demo:([A-Za-z0-9_-]{1,80})$/) : null
	if (!m) return null
	const u = conexion().prepare('SELECT id, nombre, rol, email, ve_contabilidad FROM usuarios WHERE id = ?').get(m[1])
	if (!u) return null
	return { id: u.id, name: u.nombre, role: u.rol, buzon: u.email, veContabilidad: u.ve_contabilidad === 1 }
}

export const usuariosDemo = () =>
	conexion()
		.prepare('SELECT id, nombre, rol, ve_contabilidad FROM usuarios ORDER BY rol, nombre')
		.all()
		.map(u => ({ id: u.id, nombre: u.nombre, rol: u.rol, veContabilidad: u.ve_contabilidad === 1, token: `demo:${u.id}` }))

// --- esquema (sale de la propia base, no hace falta generarlo) ---------------
let esquemaCache = null
export const esquema = () => {
	if (esquemaCache) return esquemaCache
	const tablas = conexion()
		.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name")
		.all()
	esquemaCache = Object.fromEntries(
		tablas.map(t => [
			t.name,
			{
				kind: t.type,
				columns: Object.fromEntries(
					conexion()
						.prepare(`PRAGMA table_info("${t.name}")`)
						.all()
						.map(c => [c.name, (c.type || 'TEXT').toLowerCase()]),
				),
			},
		]),
	)
	return esquemaCache
}

// --- «RLS»: qué filas ve cada usuario ----------------------------------------
const q = valor => `'${String(valor).replace(/'/g, "''")}'`

const restricciones = user => {
	const r = {}
	if (!user?.veContabilidad) r.contabilidad_movimientos = 'SELECT * FROM main.contabilidad_movimientos WHERE 0'
	if (user?.role !== 'admin') {
		const uid = q(user?.id ?? '')
		const mios = `SELECT id FROM main.clientes WHERE gestor_id = ${uid}`
		r.clientes = `SELECT * FROM main.clientes WHERE gestor_id = ${uid}`
		r.cliente_activos = `SELECT * FROM main.cliente_activos WHERE cliente_id IN (${mios})`
		r.eventos = `SELECT * FROM main.eventos WHERE cliente_id IN (${mios})`
		r.operaciones = `SELECT * FROM main.operaciones WHERE cliente_id IN (${mios})`
		r.tareas = `SELECT * FROM main.tareas WHERE asignada_a = ${uid}`
		r.usuarios = 'SELECT id, nombre, rol FROM main.usuarios'
	}
	return r
}

const conRestricciones = (user, sql) => {
	const ctes = Object.entries(restricciones(user)).map(([t, def]) => `"${t}" AS (${def})`)
	if (ctes.length === 0) return sql
	const cuerpo = sql.trim()
	return /^with\s/i.test(cuerpo)
		? `WITH ${ctes.join(', ')}, ${cuerpo.replace(/^with\s+(recursive\s+)?/i, '')}`
		: `WITH ${ctes.join(', ')} ${cuerpo}`
}

// --- consultas estructuradas (query_table) ------------------------------------
const OPERADORES_SQL = { eq: '=', neq: '!=', gt: '>', gte: '>=', lt: '<', lte: '<=' }

export const consultarTabla = async (user, { tabla, columnas, filtros, orden, limite, soloContar }) => {
	const def = esquema()[tabla]
	if (!def) return { error: `La tabla "${tabla}" no existe.` }
	const select = columnas?.length ? columnas.map(c => `"${c}"`).join(', ') : '*'
	const where = []
	const params = []
	for (const f of filtros ?? []) {
		const col = `"${f.columna}"`
		if (OPERADORES_SQL[f.operador]) {
			where.push(`${col} ${OPERADORES_SQL[f.operador]} ?`)
			params.push(typeof f.valor === 'boolean' ? Number(f.valor) : f.valor)
		} else if (f.operador === 'like' || f.operador === 'ilike') {
			// SQLite: LIKE ya ignora mayúsculas en ASCII
			where.push(`${col} LIKE ?`)
			params.push(String(f.valor))
		} else if (f.operador === 'is') {
			where.push(f.valor === null ? `${col} IS NULL` : `${col} = ?`)
			if (f.valor !== null) params.push(Number(Boolean(f.valor)))
		} else if (f.operador === 'in') {
			const lista = Array.isArray(f.valor) ? f.valor : [f.valor]
			where.push(`${col} IN (${lista.map(() => '?').join(', ') || 'NULL'})`)
			params.push(...lista)
		} else {
			return { error: `Operador no permitido: ${f.operador}.` }
		}
	}
	const filtroSql = where.length ? ` WHERE ${where.join(' AND ')}` : ''
	try {
		if (soloContar) {
			const sql = conRestricciones(user, `SELECT count(*) AS total FROM "${tabla}"${filtroSql}`)
			return { total: conexion().prepare(sql).get(...params).total }
		}
		const ordenSql = orden?.columna ? ` ORDER BY "${orden.columna}" ${orden.descendente ? 'DESC' : 'ASC'}` : ''
		const sql = conRestricciones(user, `SELECT ${select} FROM "${tabla}"${filtroSql}${ordenSql} LIMIT ${Number(limite)}`)
		return { filas: conexion().prepare(sql).all(...params) }
	} catch (err) {
		return { error: err.message }
	}
}

// --- SQL libre de solo lectura (filtro inteligente) ----------------------------
const PROHIBIDO = /\b(main|temp)\s*\.|sqlite_|\bpragma\b|\battach\b|\bload_extension\b/i
const MAX_FILAS_SQL = 500

export const consultaSql = async (user, sql) => {
	const texto = String(sql ?? '').trim().replace(/;\s*$/, '')
	if (!/^(select|with)\s/i.test(texto)) return { error: 'Solo se admite una consulta SELECT (o WITH ... SELECT).' }
	if (texto.includes(';')) return { error: 'Una sola sentencia, sin punto y coma.' }
	if (PROHIBIDO.test(texto)) return { error: 'La consulta usa un esquema o función no permitidos.' }
	try {
		const filas = []
		for (const fila of conexion().prepare(conRestricciones(user, texto)).iterate()) {
			filas.push(fila)
			if (filas.length >= MAX_FILAS_SQL) break
		}
		return { filas }
	} catch (err) {
		return { error: err.message }
	}
}

// --- términos a ocultar a un gestor (propietarios de los activos) --------------
export const terminosOcultos = async () =>
	conexion()
		.prepare('SELECT nombre, persona_contacto FROM propietarios')
		.all()
		.flatMap(p => [p.nombre, p.persona_contacto])
		.filter(Boolean)
