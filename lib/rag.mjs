// RAG del filtro inteligente, sin servicios externos: recuperación BM25 en memoria sobre dos
// colecciones:
//   - documentos: conocimiento/filtro-reglas.md (reglas de negocio, va SIEMPRE entero) y
//     data/filtro-conocimiento-auto.md (una ficha por tabla: columnas y valores reales con su
//     recuento; lo genera scripts/gen-conocimiento.mjs), troceado por tabla
//   - ejemplos: preguntas ya resueltas con su SQL final. conocimiento/filtro-ejemplos.json
//     (revisados a mano) + data/filtro-ejemplos-aprendidos.jsonl (los que el buscador guarda
//     cuando una búsqueda sale bien: así aprende)
// Los ficheros se recargan solos cuando cambian (mtime), sin reiniciar el servicio.
// El mismo motor BM25 (indice/puntuar) lo usa la consulta de documentación (formacion.mjs).
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs'

import { CONOCIMIENTO_DIR, DATA_DIR } from './config.mjs'

const MAX_FICHA = 5000

const F_BASE = `${CONOCIMIENTO_DIR}/filtro-reglas.md`
const F_AUTO = `${DATA_DIR}/filtro-conocimiento-auto.md`
const F_EJ_BASE = `${CONOCIMIENTO_DIR}/filtro-ejemplos.json`
const F_EJ_AUTO = `${DATA_DIR}/filtro-ejemplos-aprendidos.jsonl`

const STOP = new Set(
	'el la los las un una unos unas de del al a en y o que con por para sin se su sus es son mas más me mi lo le les como cual cuales cuál este esta estos estas ese esa hay muy ya todo todos toda todas tiene tienen tengan tenga ha han quiero dame ver muestra muestrame enseña enseñame busca buscar activos activo inmuebles inmueble'.split(' '),
)
// la jerga del equipo → palabras que aparecen en las fichas de tabla
const SINONIMOS = {
	foto: ['fotos'],
	cliente: ['clientes', 'cliente_activos', 'interesados'],
	interesado: ['cliente_activos', 'interes'],
	interesados: ['cliente_activos', 'interes'],
	oferta: ['operaciones', 'precio_oferta'],
	ofertas: ['operaciones', 'precio_oferta'],
	reservado: ['estado', 'operaciones', 'reserva'],
	vendido: ['estado', 'operaciones', 'cerrada'],
	cierre: ['operaciones', 'notaria'],
	notaria: ['operaciones', 'fecha_notaria'],
	publicado: ['publicado', 'web'],
	precio: ['precio', 'valor_mercado'],
	barato: ['precio'],
	caro: ['precio'],
	descuento: ['valor_mercado', 'precio'],
	ocupado: ['ocupacion'],
	okupa: ['ocupacion'],
	libre: ['ocupacion'],
	propietario: ['propietarios', 'propietario_id'],
	fondo: ['propietarios', 'propietario_id'],
	nuevo: ['creado_en'],
	reciente: ['creado_en'],
	ultimo: ['creado_en', 'actualizado_en'],
	actualizado: ['actualizado_en'],
	metros: ['superficie'],
	grande: ['superficie'],
	tarea: ['tareas'],
	piso: ['vivienda'],
	pisos: ['vivienda'],
}

export const tokens = texto =>
	String(texto)
		.toLowerCase()
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
		.split(/[^a-z0-9_]+/)
		.filter(t => t.length > 1 && !STOP.has(t))
		.flatMap(t => {
			// plural español sencillo: «casas» → casa, «ocupados» → ocupado
			const raiz = t.length > 4 && t.endsWith('s') ? t.slice(0, -1) : t
			// asset_portal_images → también asset, portal, images, image
			const partes = t.includes('_')
				? t.split('_').flatMap(p => (p.length > 4 && p.endsWith('s') ? [p, p.slice(0, -1)] : [p]))
				: []
			return [raiz, ...partes, ...(SINONIMOS[t] ?? []), ...(SINONIMOS[raiz] ?? [])]
		})

// BM25 sobre una lista de textos ya troceados
export const indice = docs => {
	const toks = docs.map(d => tokens(d))
	const df = new Map()
	for (const ts of toks) for (const t of new Set(ts)) df.set(t, (df.get(t) ?? 0) + 1)
	const avg = toks.reduce((s, ts) => s + ts.length, 0) / Math.max(1, toks.length)
	return { toks, df, avg, n: docs.length }
}
export const puntuar = (idx, consulta, k1 = 1.4, b = 0.75) => {
	const q = [...new Set(tokens(consulta))]
	return idx.toks.map((ts, i) => {
		const tf = new Map()
		for (const t of ts) tf.set(t, (tf.get(t) ?? 0) + 1)
		let s = 0
		for (const t of q) {
			const f = tf.get(t)
			if (!f) continue
			const idf = Math.log(1 + (idx.n - idx.df.get(t) + 0.5) / (idx.df.get(t) + 0.5))
			s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * ts.length) / idx.avg)))
		}
		return { i, s }
	})
}

// --- carga con recarga por mtime ---
const cache = new Map()
export const leer = (fichero, parse) => {
	if (!existsSync(fichero)) return parse('')
	const m = statSync(fichero).mtimeMs
	const hit = cache.get(fichero)
	if (hit && hit.m === m) return hit.v
	const v = parse(readFileSync(fichero, 'utf8'))
	cache.set(fichero, { m, v })
	return v
}

const secciones = () =>
	leer(F_AUTO, txt => {
		const partes = txt.split(/\n(?=## )/).filter(p => p.startsWith('## '))
		const nombres = partes.map(p => p.slice(3).split(/\s/)[0])
		return { partes, nombres, idx: indice(partes.map((p, i) => `${nombres[i]} ${nombres[i]} ${p}`)) }
	})

const ejemplos = () => {
	const base = leer(F_EJ_BASE, txt => (txt.trim() ? JSON.parse(txt) : []))
	const auto = leer(F_EJ_AUTO, txt =>
		txt
			.split('\n')
			.filter(Boolean)
			.map(l => {
				try {
					return JSON.parse(l)
				} catch {
					return null
				}
			})
			.filter(Boolean),
	)
	// los revisados mandan; de los automáticos, el último por pregunta
	const vistos = new Set(base.map(e => normalizar(e.pregunta)))
	const lista = [...base]
	for (const e of [...auto].reverse()) {
		const k = normalizar(e.pregunta)
		if (vistos.has(k)) continue
		vistos.add(k)
		lista.push(e)
	}
	return { lista, idx: indice(lista.map(e => `${e.pregunta} ${e.pregunta} ${e.sql ?? ''}`)) }
}

const normalizar = t =>
	String(t)
		.toLowerCase()
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
		.replace(/\s+/g, ' ')
		.trim()

export const reglasBase = () => leer(F_BASE, txt => txt)

/** contexto recuperado para una pregunta: fichas de tabla y ejemplos parecidos */
export const recuperar = (pregunta, { tablas = 4, ejemplosMax = 5 } = {}) => {
	const sec = secciones()
	const elegidas = new Set()
	// la ficha de activos va siempre: casi todo pasa por ahí
	const iActivos = sec.nombres.indexOf('activos')
	if (iActivos >= 0) elegidas.add(iActivos)
	for (const { i, s } of puntuar(sec.idx, pregunta).sort((a, b) => b.s - a.s)) {
		if (elegidas.size >= tablas + 1 || s <= 0) break
		elegidas.add(i)
	}
	const ej = ejemplos()
	const parecidos = puntuar(ej.idx, pregunta)
		.filter(x => x.s > 0)
		.sort((a, b) => b.s - a.s)
		.slice(0, ejemplosMax)
		.map(x => ej.lista[x.i])
	return {
		tablas: [...elegidas].map(i => sec.nombres[i]),
		// la de activos entera; el resto recortadas por si alguna tabla tiene cientos de columnas
		fichas: [...elegidas]
			.map(i =>
				sec.nombres[i] === 'activos' || sec.partes[i].length <= MAX_FICHA
					? sec.partes[i]
					: `${sec.partes[i].slice(0, MAX_FICHA)}\n… (ficha recortada)`,
			)
			.join('\n\n'),
		ejemplos: parecidos,
	}
}

/** guarda una búsqueda que ha salido bien para que las próximas parecidas la aprovechen */
export const aprender = ({ pregunta, sql, explicacion, ids, ms }) => {
	if (!sql || !ids) return
	try {
		appendFileSync(
			F_EJ_AUTO,
			`${JSON.stringify({ pregunta, sql, explicacion, ids, ms, at: new Date().toISOString() })}\n`,
		)
	} catch {
		// aprender es un extra: si no se puede escribir, la búsqueda ya ha contestado
	}
}

/** el ejemplo resuelto más parecido y su puntuación BM25 (lo usa el motor demo del filtro) */
export const masParecido = pregunta => {
	const ej = ejemplos()
	const [mejor] = puntuar(ej.idx, pregunta).sort((a, b) => b.s - a.s)
	if (!mejor || mejor.s <= 0) return null
	return { ...ej.lista[mejor.i], puntuacion: mejor.s }
}
