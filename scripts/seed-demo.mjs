// Genera data/demo.db: un CRM inmobiliario de ejemplo con datos INVENTADOS.
//
// Todo es ficticio: nombres, propietarios, direcciones, teléfonos (rango 910 000 xxx) y correos
// (@example.com). Las fechas se calculan respecto a hoy para que preguntas como «clientes de
// esta semana» o «activos que han entrado este mes» den resultados con sentido.
//
// Uso: node scripts/seed-demo.mjs   (sobrescribe data/demo.db)
import { mkdirSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const DATA_DIR = process.env.FARO_DATA_DIR ?? new URL('../data', import.meta.url).pathname
mkdirSync(DATA_DIR, { recursive: true })
const RUTA = `${DATA_DIR}/demo.db`
rmSync(RUTA, { force: true })
const db = new DatabaseSync(RUTA)

// aleatorio con semilla: la demo sale igual en cada máquina
let semilla = 20261201
const azar = () => {
	semilla = (semilla + 0x6d2b79f5) | 0
	let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla)
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const elige = lista => lista[Math.floor(azar() * lista.length)]
const entre = (a, b) => Math.floor(a + azar() * (b - a + 1))
const uuid = () =>
	'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
		const r = Math.floor(azar() * 16)
		return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
	})
const haceDias = (d, h = entre(8, 19)) => {
	const f = new Date()
	f.setUTCDate(f.getUTCDate() - d)
	f.setUTCHours(h, entre(0, 59), entre(0, 59), 0)
	return f.toISOString()
}
const enDias = d => {
	const f = new Date()
	f.setUTCDate(f.getUTCDate() + d)
	return f.toISOString().slice(0, 10)
}

db.exec(`
CREATE TABLE usuarios (
	id TEXT PRIMARY KEY,
	nombre TEXT NOT NULL,
	rol TEXT NOT NULL CHECK (rol IN ('admin','gestor')),
	email TEXT NOT NULL,
	ve_contabilidad INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE propietarios (
	id TEXT PRIMARY KEY,
	nombre TEXT NOT NULL,
	tipo TEXT NOT NULL,
	email_contacto TEXT,
	telefono_contacto TEXT,
	persona_contacto TEXT
);
CREATE TABLE activos (
	id TEXT PRIMARY KEY,
	referencia TEXT NOT NULL UNIQUE,
	categoria TEXT NOT NULL,
	tipo TEXT NOT NULL,
	direccion TEXT NOT NULL,
	municipio TEXT NOT NULL,
	provincia TEXT NOT NULL,
	precio INTEGER NOT NULL,
	valor_mercado INTEGER,
	superficie INTEGER,
	habitaciones INTEGER,
	banos INTEGER,
	estado TEXT NOT NULL,
	ocupacion TEXT NOT NULL,
	publicado INTEGER NOT NULL DEFAULT 0,
	fotos INTEGER NOT NULL DEFAULT 0,
	propietario_id TEXT REFERENCES propietarios(id),
	creado_en TEXT NOT NULL,
	actualizado_en TEXT NOT NULL
);
CREATE TABLE clientes (
	id TEXT PRIMARY KEY,
	nombre TEXT NOT NULL,
	telefono TEXT,
	email TEXT,
	fase TEXT NOT NULL,
	origen TEXT NOT NULL,
	gestor_id TEXT REFERENCES usuarios(id),
	nda_firmado INTEGER NOT NULL DEFAULT 0,
	presupuesto INTEGER,
	creado_en TEXT NOT NULL,
	ultima_actividad TEXT
);
CREATE TABLE cliente_activos (
	cliente_id TEXT REFERENCES clientes(id),
	activo_id TEXT REFERENCES activos(id),
	interes TEXT NOT NULL,
	creado_en TEXT NOT NULL,
	PRIMARY KEY (cliente_id, activo_id)
);
CREATE TABLE eventos (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	cliente_id TEXT REFERENCES clientes(id),
	tipo TEXT NOT NULL,
	resumen TEXT NOT NULL,
	creado_en TEXT NOT NULL
);
CREATE TABLE tareas (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	titulo TEXT NOT NULL,
	estado TEXT NOT NULL,
	prioridad TEXT NOT NULL,
	vence TEXT,
	asignada_a TEXT REFERENCES usuarios(id),
	cliente_id TEXT REFERENCES clientes(id),
	creado_en TEXT NOT NULL
);
CREATE TABLE operaciones (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	activo_id TEXT REFERENCES activos(id),
	cliente_id TEXT REFERENCES clientes(id),
	fase TEXT NOT NULL,
	precio_oferta INTEGER,
	precio_final INTEGER,
	fecha_notaria TEXT,
	creado_en TEXT NOT NULL
);
CREATE TABLE contabilidad_movimientos (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	fecha TEXT NOT NULL,
	concepto TEXT NOT NULL,
	importe REAL NOT NULL
);
`)

// todo en una transacción: sin ella cada INSERT es un fsync y tarda minutos
db.exec('BEGIN')

// --- usuarios (las cuentas que se eligen en la demo) ----------------------
const usuarios = [
	{ id: 'u-admin-marta', nombre: 'Marta Soler', rol: 'admin', email: 'marta@example.com', ve_contabilidad: 1 },
	{ id: 'u-admin-hugo', nombre: 'Hugo Ribas', rol: 'admin', email: 'hugo@example.com', ve_contabilidad: 0 },
	{ id: 'u-gestor-jorge', nombre: 'Jorge Méndez', rol: 'gestor', email: 'jorge@example.com', ve_contabilidad: 0 },
	{ id: 'u-gestor-nuria', nombre: 'Nuria Camps', rol: 'gestor', email: 'nuria@example.com', ve_contabilidad: 0 },
	{ id: 'u-gestor-ivan', nombre: 'Iván Torres', rol: 'gestor', email: 'ivan@example.com', ve_contabilidad: 0 },
]
const insU = db.prepare('INSERT INTO usuarios VALUES (?,?,?,?,?)')
for (const u of usuarios) insU.run(u.id, u.nombre, u.rol, u.email, u.ve_contabilidad)
const gestores = usuarios.filter(u => u.rol === 'gestor')

// --- propietarios (fondos y entidades ficticias) ---------------------------
const propietarios = [
	['Fondo Atlántico Capital', 'fondo', 'Laura Pons'],
	['Meridia Activos', 'gestora', 'Óscar Vidal'],
	['Banco Ejemplo', 'entidad', 'Raquel Gil'],
	['Cartera Norte Inversiones', 'fondo', 'Tomás Rey'],
	['Horizonte Real Estate', 'gestora', 'Elena Font'],
].map(([nombre, tipo, persona], i) => ({
	id: uuid(),
	nombre,
	tipo,
	email: `activos${i + 1}@example.com`,
	telefono: `910 000 1${String(i).padStart(2, '0')}`,
	persona,
}))
const insP = db.prepare('INSERT INTO propietarios VALUES (?,?,?,?,?,?)')
for (const p of propietarios) insP.run(p.id, p.nombre, p.tipo, p.email, p.telefono, p.persona)

// --- activos ---------------------------------------------------------------
const zonas = [
	['Barcelona', ['Barcelona', 'Sabadell', 'Terrassa', 'Badalona', 'Mataró']],
	['Madrid', ['Madrid', 'Alcalá de Henares', 'Getafe', 'Móstoles']],
	['Valencia', ['Valencia', 'Gandia', 'Sagunto', 'Torrent']],
	['Málaga', ['Málaga', 'Marbella', 'Vélez-Málaga']],
	['Sevilla', ['Sevilla', 'Dos Hermanas', 'Utrera']],
	['Alicante', ['Alicante', 'Elche', 'Torrevieja']],
	['Girona', ['Girona', 'Figueres', 'Blanes']],
	['Zaragoza', ['Zaragoza', 'Calatayud']],
]
const calles = ['Calle Mayor', 'Avenida del Mar', 'Calle de la Industria', 'Paseo de los Olmos', 'Calle Sol', 'Ronda Norte', 'Calle Nueva', 'Plaza de la Fuente', 'Camino Viejo', 'Calle del Río']
const tipos = [
	['Vivienda', 0.45, [60, 120], [90_000, 260_000]],
	['Chalet', 0.12, [140, 320], [180_000, 520_000]],
	['Local', 0.15, [50, 300], [40_000, 240_000]],
	['Nave', 0.1, [300, 2000], [120_000, 900_000]],
	['Suelo', 0.08, [500, 6000], [60_000, 700_000]],
	['Garaje', 0.1, [10, 30], [6_000, 30_000]],
]
const eligeTipo = () => {
	let r = azar()
	for (const t of tipos) {
		if ((r -= t[1]) <= 0) return t
	}
	return tipos[0]
}
const categorias = ['REO', 'REO', 'REO', 'NPL', 'NPL', 'CDR']
const estados = ['disponible', 'disponible', 'disponible', 'disponible', 'reservado', 'vendido']

const activos = []
const insA = db.prepare('INSERT INTO activos VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
for (let i = 0; i < 160; i++) {
	const [provincia, municipios] = elige(zonas)
	const [tipo, , sup, precioRango] = eligeTipo()
	const categoria = elige(categorias)
	const superficie = entre(sup[0], sup[1])
	const precio = Math.round(entre(precioRango[0], precioRango[1]) / 500) * 500
	const descuento = categoria === 'NPL' ? 0.55 : categoria === 'CDR' ? 0.65 : 0.8
	const valorMercado = Math.round(precio / descuento / 1000) * 1000
	const vivienda = tipo === 'Vivienda' || tipo === 'Chalet'
	const creado = entre(0, 240)
	const a = {
		id: uuid(),
		referencia: `${categoria}-${entre(100, 199)}-${String(entre(1, 999)).padStart(3, '0')}`,
		categoria,
		tipo,
		direccion: `${elige(calles)} ${entre(1, 140)}`,
		municipio: elige(municipios),
		provincia,
		precio,
		valor_mercado: valorMercado,
		superficie,
		habitaciones: vivienda ? entre(1, 5) : null,
		banos: vivienda ? entre(1, 3) : null,
		estado: elige(estados),
		ocupacion: categoria === 'NPL' ? elige(['ocupado', 'libre', 'desconocido']) : elige(['libre', 'libre', 'libre', 'ocupado']),
		publicado: azar() < 0.7 ? 1 : 0,
		fotos: azar() < 0.18 ? 0 : entre(3, 24),
		propietario_id: elige(propietarios).id,
		creado_en: haceDias(creado),
		actualizado_en: haceDias(Math.max(0, creado - entre(0, creado))),
	}
	if (activos.some(x => x.referencia === a.referencia)) continue
	activos.push(a)
	insA.run(...Object.values(a))
}

// --- clientes, intereses y eventos -----------------------------------------
const nombres = ['Sergio', 'Carmen', 'Pablo', 'Lucía', 'Andrés', 'Marina', 'Raúl', 'Patricia', 'Diego', 'Silvia', 'Rubén', 'Beatriz', 'Víctor', 'Irene', 'Javier', 'Claudia', 'Mario', 'Eva', 'Héctor', 'Alba', 'Gonzalo', 'Sara', 'Fernando', 'Noelia']
const apellidos = ['García', 'Martín', 'López', 'Sánchez', 'Romero', 'Navarro', 'Ortega', 'Molina', 'Castro', 'Rubio', 'Serrano', 'Blanco', 'Prieto', 'Herrera', 'Vega', 'Iglesias']
const fases = ['nuevo', 'nuevo', 'en_conversacion', 'en_conversacion', 'cualificado', 'seguimiento', 'oferta', 'reservado', 'descartado']
const origenes = ['web', 'portal', 'portal', 'portal', 'referido', 'llamada', 'redes']
const clientes = []
const insC = db.prepare('INSERT INTO clientes VALUES (?,?,?,?,?,?,?,?,?,?,?)')
for (let i = 0; i < 120; i++) {
	const nombre = `${elige(nombres)} ${elige(apellidos)}`
	const creado = entre(0, 120)
	const c = {
		id: uuid(),
		nombre,
		telefono: `910 ${String(entre(100, 999))} ${String(entre(100, 999))}`,
		email: `${nombre.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(' ', '.')}${i}@example.com`,
		fase: elige(fases),
		origen: elige(origenes),
		gestor_id: elige(gestores).id,
		nda_firmado: azar() < 0.35 ? 1 : 0,
		presupuesto: Math.round(entre(60, 600)) * 1000,
		creado_en: haceDias(creado),
		ultima_actividad: haceDias(Math.max(0, creado - entre(0, creado))),
	}
	clientes.push(c)
	insC.run(...Object.values(c))
}

const insCA = db.prepare('INSERT OR IGNORE INTO cliente_activos VALUES (?,?,?,?)')
const insE = db.prepare('INSERT INTO eventos (cliente_id, tipo, resumen, creado_en) VALUES (?,?,?,?)')
const resumenes = {
	llamada: ['Llamada de presentación, busca inversión para alquilar', 'Pregunta por el estado de ocupación', 'Quiere visitar el inmueble la semana que viene', 'Pide la nota simple del activo'],
	correo: ['Enviada la ficha del activo', 'Enviado el acuerdo de confidencialidad', 'Recibida contraoferta por correo'],
	visita: ['Visita realizada, le encaja la zona', 'Visita realizada, ve demasiada reforma'],
	nota: ['Tiene financiación preaprobada', 'Solo compra al contado', 'Busca rentabilidad superior al 6 %'],
}
for (const c of clientes) {
	for (let k = 0; k < entre(0, 3); k++) {
		const a = elige(activos)
		insCA.run(c.id, a.id, elige(['alto', 'medio', 'bajo']), c.creado_en)
	}
	const dias = Math.round((Date.now() - Date.parse(c.creado_en)) / 86_400_000)
	for (let k = 0; k < entre(1, 4); k++) {
		const tipo = elige(Object.keys(resumenes))
		insE.run(c.id, tipo, elige(resumenes[tipo]), haceDias(entre(0, dias)))
	}
}

// --- tareas ----------------------------------------------------------------
const insT = db.prepare('INSERT INTO tareas (titulo, estado, prioridad, vence, asignada_a, cliente_id, creado_en) VALUES (?,?,?,?,?,?,?)')
const titulos = ['Llamar para confirmar visita', 'Pedir nota simple actualizada', 'Enviar ficha y fotos', 'Revisar oferta recibida', 'Actualizar precio en la web', 'Preparar documentación de reserva', 'Hacer seguimiento tras la visita', 'Confirmar disponibilidad con el propietario']
for (let i = 0; i < 45; i++) {
	const c = elige(clientes)
	insT.run(
		elige(titulos),
		elige(['pendiente', 'pendiente', 'en_curso', 'completada', 'cancelada']),
		elige(['alta', 'media', 'media', 'baja']),
		enDias(entre(-6, 14)),
		azar() < 0.8 ? c.gestor_id : 'u-admin-hugo',
		c.id,
		haceDias(entre(0, 30)),
	)
}

// --- operaciones -----------------------------------------------------------
const insO = db.prepare('INSERT INTO operaciones (activo_id, cliente_id, fase, precio_oferta, precio_final, fecha_notaria, creado_en) VALUES (?,?,?,?,?,?,?)')
for (const a of activos.filter(x => x.estado !== 'disponible')) {
	const c = elige(clientes)
	const vendido = a.estado === 'vendido'
	const oferta = Math.round((a.precio * (0.88 + azar() * 0.1)) / 500) * 500
	insO.run(
		a.id,
		c.id,
		vendido ? 'cerrada' : elige(['oferta', 'reserva', 'arras']),
		oferta,
		vendido ? Math.round((oferta * 1.02) / 500) * 500 : null,
		vendido ? enDias(-entre(1, 60)) : azar() < 0.5 ? enDias(entre(5, 40)) : null,
		haceDias(entre(0, 60)),
	)
}
for (let i = 0; i < 6; i++) {
	const a = elige(activos.filter(x => x.estado === 'disponible'))
	insO.run(a.id, elige(clientes).id, 'caida', Math.round(a.precio * 0.7), null, null, haceDias(entre(0, 60)))
}

// --- contabilidad (solo la ve quien tiene ve_contabilidad) -----------------
const insM = db.prepare('INSERT INTO contabilidad_movimientos (fecha, concepto, importe) VALUES (?,?,?)')
const conceptos = [['Honorarios de intermediación', 1], ['Publicidad en portales', -1], ['Alquiler de oficina', -1], ['Servicios profesionales', -1], ['Honorarios de asesoría a inversor', 1]]
for (let i = 0; i < 40; i++) {
	const [concepto, signo] = elige(conceptos)
	insM.run(haceDias(entre(0, 90)).slice(0, 10), concepto, signo * entre(300, 9000))
}

db.exec('COMMIT')

const cuenta = t => db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n
console.log(
	`[seed] ${RUTA}: ${cuenta('activos')} activos, ${cuenta('clientes')} clientes, ${cuenta('tareas')} tareas, ${cuenta('operaciones')} operaciones (todo inventado)`,
)
db.close()
