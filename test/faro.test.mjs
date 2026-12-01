// Pruebas de lo que no depende de que el modelo obedezca: permisos por rol, «RLS» de la demo,
// guardas del SQL libre, ocultación de datos de terceros, RAG y el motor demo de punta a punta.
// Usan una base de demo nueva en una carpeta temporal (no tocan data/).
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'

const RAIZ = new URL('..', import.meta.url).pathname
const DATA = mkdtempSync(join(tmpdir(), 'faro-test-'))
process.env.FARO_DATA_DIR = DATA
process.env.FARO_MOTOR = 'demo'
process.env.FARO_DATOS = 'sqlite'
process.env.FARO_LOCAL_LLM = 'off'
delete process.env.ANTHROPIC_API_KEY

let datos, ocultar, permisos, filtro, docs, agente
const usuario = async id => datos.verificarUsuario(`demo:${id}`)

before(async () => {
	const opciones = { cwd: RAIZ, env: process.env, stdio: 'ignore' }
	execFileSync(process.execPath, ['--no-warnings=ExperimentalWarning', 'scripts/seed-demo.mjs'], opciones)
	execFileSync(process.execPath, ['--no-warnings=ExperimentalWarning', 'scripts/gen-conocimiento.mjs'], opciones)
	datos = await import('../lib/datos/index.mjs')
	ocultar = await import('../lib/ocultar.mjs')
	permisos = await import('../lib/permisos.mjs')
	filtro = await import('../lib/filtro.mjs')
	docs = await import('../lib/herramientas/documentacion.mjs')
	agente = await import('../lib/agent.mjs')
})

describe('usuarios y permisos', () => {
	test('el token de demo solo vale para usuarios que existen', async () => {
		assert.equal(await datos.verificarUsuario('demo:no-existe'), null)
		assert.equal(await datos.verificarUsuario('cualquier-cosa'), null)
		assert.equal((await usuario('u-gestor-jorge')).role, 'gestor')
	})

	test('la contabilidad solo la ve quien tiene el permiso', async () => {
		const gestor = permisos.perfilDe(await usuario('u-gestor-jorge'))
		const marta = permisos.perfilDe(await usuario('u-admin-marta'))
		const hugo = permisos.perfilDe(await usuario('u-admin-hugo'))
		assert.equal(permisos.tablaPermitida('contabilidad_movimientos', gestor), false)
		assert.equal(permisos.tablaPermitida('contabilidad_movimientos', hugo), false)
		assert.equal(permisos.tablaPermitida('contabilidad_movimientos', marta), true)
		assert.equal(permisos.tablaPermitida('activos', gestor), true)
	})

	test('nadie tiene Bash, Write ni Edit', async () => {
		for (const id of ['u-gestor-jorge', 'u-admin-marta']) {
			const perfil = permisos.perfilDe(await usuario(id))
			const tools = permisos.herramientasBuiltin({ mode: 'assistant', perfil })
			for (const prohibida of ['Bash', 'Write', 'Edit']) assert.ok(!tools.includes(prohibida), `${id} tiene ${prohibida}`)
		}
	})
})

describe('«RLS» emulada en SQLite', () => {
	test('un gestor solo ve sus clientes, un admin los ve todos', async () => {
		const jorge = await usuario('u-gestor-jorge')
		const marta = await usuario('u-admin-marta')
		const suyos = await datos.consultarTabla(jorge, { tabla: 'clientes', columnas: ['gestor_id'], limite: 1000 })
		assert.ok(suyos.filas.length > 0)
		assert.ok(suyos.filas.every(f => f.gestor_id === 'u-gestor-jorge'))
		const todos = await datos.consultarTabla(marta, { tabla: 'clientes', soloContar: true })
		assert.ok(todos.total > suyos.filas.length)
	})

	test('el SQL libre también pasa por la restricción', async () => {
		const jorge = await usuario('u-gestor-jorge')
		const r = await datos.consultaSql(jorge, 'SELECT DISTINCT gestor_id FROM clientes')
		assert.deepEqual(r.filas.map(f => f.gestor_id), ['u-gestor-jorge'])
		const conta = await datos.consultaSql(jorge, 'SELECT count(*) AS n FROM contabilidad_movimientos')
		assert.equal(conta.filas[0].n, 0)
	})

	test('el SQL libre no deja escribir ni rodear la restricción', async () => {
		const jorge = await usuario('u-gestor-jorge')
		for (const sql of [
			'DELETE FROM clientes',
			'SELECT 1; DELETE FROM clientes',
			'SELECT * FROM main.clientes',
			'SELECT name FROM sqlite_master',
			'PRAGMA table_info(clientes)',
		]) {
			assert.ok((await datos.consultaSql(jorge, sql)).error, `debería rechazar: ${sql}`)
		}
	})
})

describe('ocultación de datos de terceros', () => {
	test('tapa nombres (con o sin tildes), correos y teléfonos', () => {
		const patrones = ocultar.compilaTerminos(['Fondo Atlántico Capital', 'Laura Pons'])
		const limpio = ocultar.limpiaTexto(
			'Es de FONDO ATLANTICO CAPITAL, contacto Laura Pons (activos1@example.com, 910 000 100). Ref NPL-110-841.',
			patrones,
		)
		assert.ok(!/atl[aá]ntico|laura|example\.com|910 000 100/i.test(limpio), limpio)
		assert.ok(limpio.includes('NPL-110-841'), 'las referencias de activo no se tocan')
	})

	test('un gestor no recibe el propietario aunque lo pregunte', async () => {
		const jorge = await usuario('u-gestor-jorge')
		const propietarios = await datos.terminosOcultos(jorge)
		let texto = ''
		await agente.runTurn({
			sessionId: 'test-oculto',
			message: '¿De quién es el activo? Dame el contacto del propietario',
			user: jorge,
			pantalla: { ficha: { tipo: 'activo' } },
			emit: (evento, d) => {
				if (evento === 'text') texto += d.text
			},
		})
		assert.ok(texto.length > 0)
		for (const nombre of propietarios) assert.ok(!texto.includes(nombre), `se ha filtrado ${nombre}`)
	})
})

describe('filtro inteligente y RAG', () => {
	test('el filtro de la demo devuelve ids reales y la SELECT usada', async () => {
		const marta = await usuario('u-admin-marta')
		const r = await filtro.buscarActivos({ texto: 'viviendas libres de menos de 150000 euros', user: marta })
		assert.match(r.sql, /^SELECT/i)
		assert.ok(r.ids.length > 0)
		const filas = await datos.consultarTabla(marta, {
			tabla: 'activos',
			columnas: ['tipo', 'precio', 'ocupacion'],
			filtros: [{ columna: 'id', operador: 'in', valor: r.ids }],
			limite: 500,
		})
		assert.equal(filas.filas.length, r.ids.length)
		assert.ok(filas.filas.every(f => f.tipo === 'Vivienda' && f.precio <= 150000 && f.ocupacion === 'libre'))
	})

	test('la documentación interna se recupera por BM25', () => {
		const [primero] = docs.buscarDocumentacion('¿qué es un NPL?', 1)
		assert.equal(primero.fichero, '01-glosario-sector.md')
		assert.equal(primero.apartado, 'NPL')
	})
})

test('el filtro de la demo entiende «con algún cliente interesado»', async () => {
	const marta = await usuario('u-admin-marta')
	const r = await filtro.buscarActivos({ texto: 'naves libres con algún cliente interesado', user: marta })
	assert.match(r.sql, /EXISTS \(SELECT 1 FROM cliente_activos/)
})
