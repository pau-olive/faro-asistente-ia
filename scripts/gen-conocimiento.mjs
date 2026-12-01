// Genera data/filtro-conocimiento-auto.md: la parte «documental» del RAG del filtro inteligente.
// Para cada tabla: número de filas, columnas con su tipo y, en las columnas de texto o booleanas
// con pocos valores distintos, esos valores con su recuento. Con eso el modelo escribe
// `estado = 'disponible'` sin tener que ir a mirar antes qué valores existen.
//
// Se lanza a mano (o por cron) cuando cambia el esquema o los datos:
//   node scripts/gen-conocimiento.mjs
// Esta versión lee la base SQLite de la demo. Contra Postgres es lo mismo con
// information_schema y una cuenta de servicio de solo lectura.
import { writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const DATA_DIR = process.env.FARO_DATA_DIR ?? new URL('../data', import.meta.url).pathname
const db = new DatabaseSync(process.env.FARO_SQLITE_PATH ?? `${DATA_DIR}/demo.db`, { readOnly: true })

// la contabilidad no entra en el RAG: el buscador nunca debe proponer filtrar por ella
const TABLAS = ['activos', 'cliente_activos', 'clientes', 'operaciones', 'eventos', 'tareas', 'propietarios']
const MAX_VALORES = 20
// texto libre o identificadores: no se listan sus valores
const NO_VALORES = /(^id$|_id$|nombre|direccion|email|telefono|resumen|titulo|referencia|persona|_en$|fecha|vence)/i

const partes = ['# Fichas de tabla (generado por scripts/gen-conocimiento.mjs, no editar a mano)', '']
for (const t of TABLAS) {
	const n = db.prepare(`SELECT count(*) AS n FROM "${t}"`).get().n
	const cols = db.prepare(`PRAGMA table_info("${t}")`).all()
	partes.push(`## ${t} (${n} filas)`, '')
	for (const c of cols) {
		let linea = `- ${c.name} (${(c.type || 'text').toLowerCase()})`
		if (!NO_VALORES.test(c.name)) {
			const distintos = db.prepare(`SELECT count(DISTINCT "${c.name}") AS n FROM "${t}"`).get().n
			if (distintos > 0 && distintos <= MAX_VALORES) {
				const valores = db
					.prepare(`SELECT "${c.name}" AS v, count(*) AS n FROM "${t}" GROUP BY 1 ORDER BY 2 DESC`)
					.all()
					.map(r => `${r.v === null ? 'null' : r.v} (${r.n})`)
				linea += `: ${valores.join(', ')}`
			} else if (/integer|real/i.test(c.type)) {
				const r = db.prepare(`SELECT min("${c.name}") AS a, max("${c.name}") AS b FROM "${t}"`).get()
				linea += `: de ${r.a} a ${r.b}`
			}
		}
		partes.push(linea)
	}
	partes.push('')
}
writeFileSync(`${DATA_DIR}/filtro-conocimiento-auto.md`, partes.join('\n'))
console.log(`[conocimiento] ${DATA_DIR}/filtro-conocimiento-auto.md: ${TABLAS.length} tablas`)
