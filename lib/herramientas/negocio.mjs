// Cifras de negocio ya contadas, para que «¿cómo va la captación?» se conteste con datos y no
// con un «no sé qué es eso». Solo usa consultas estructuradas (query_table por debajo), así que
// funciona igual con SQLite que con Supabase y respeta los permisos de quien pregunta.
import { z } from 'zod'

import { consultarTabla } from '../datos/index.mjs'
import { grupo, herramienta } from './base.mjs'

export const OBJETIVO_SEMANAL_CLIENTES = Number(process.env.FARO_OBJETIVO_CLIENTES ?? 25)

const haceDias = d => new Date(Date.now() - d * 86_400_000).toISOString()

const cuenta = async (user, tabla, filtros) => (await consultarTabla(user, { tabla, filtros, soloContar: true })).total ?? 0

const reparto = async (user, tabla, columna) => {
	const r = await consultarTabla(user, { tabla, columnas: [columna], limite: 5000 })
	const n = {}
	for (const f of r.filas ?? []) n[f[columna]] = (n[f[columna]] ?? 0) + 1
	return n
}

export const resumenNegocio = async (user, area) => {
	const h7 = haceDias(7)
	const h14 = haceDias(14)
	if (area === 'clientes') {
		const ultimos7 = await cuenta(user, 'clientes', [{ columna: 'creado_en', operador: 'gte', valor: h7 }])
		const anteriores7 = await cuenta(user, 'clientes', [
			{ columna: 'creado_en', operador: 'gte', valor: h14 },
			{ columna: 'creado_en', operador: 'lt', valor: h7 },
		])
		return {
			area,
			nuevos_ultimos_7_dias: ultimos7,
			nuevos_7_dias_anteriores: anteriores7,
			objetivo_semanal: OBJETIVO_SEMANAL_CLIENTES,
			por_fase: await reparto(user, 'clientes', 'fase'),
			por_origen: await reparto(user, 'clientes', 'origen'),
		}
	}
	if (area === 'cartera') {
		return {
			area,
			activos_nuevos_ultimos_7_dias: await cuenta(user, 'activos', [{ columna: 'creado_en', operador: 'gte', valor: h7 }]),
			activos_nuevos_7_dias_anteriores: await cuenta(user, 'activos', [
				{ columna: 'creado_en', operador: 'gte', valor: h14 },
				{ columna: 'creado_en', operador: 'lt', valor: h7 },
			]),
			por_estado: await reparto(user, 'activos', 'estado'),
			por_categoria: await reparto(user, 'activos', 'categoria'),
			sin_fotos: await cuenta(user, 'activos', [{ columna: 'fotos', operador: 'eq', valor: 0 }]),
		}
	}
	return {
		area: 'operaciones',
		por_fase: await reparto(user, 'operaciones', 'fase'),
		nuevas_ultimos_7_dias: await cuenta(user, 'operaciones', [{ columna: 'creado_en', operador: 'gte', valor: h7 }]),
	}
}

export const GLOSARIO_NEGOCIO = `

CÓMO HABLAS (regla de la casa)
- Hablas en lenguaje de negocio, como una compañera del equipo. NUNCA enseñas nombres de tablas, columnas, herramientas ni ids técnicos. Di «clientes», «activos», «operaciones».
- Si no puedes leer un dato por permisos, dilo en una frase («eso no lo puedo ver con tu perfil») y sigue con lo que sí puedes dar.
- Si una consulta falla, la corriges y reintentas; el usuario no tiene que enterarse.

QUÉ ES CADA COSA (los nombres entre paréntesis son solo para que consultes la base)
- Activos (activos): la cartera de inmuebles. Categoría REO (inmueble adjudicado), NPL (préstamo con garantía hipotecaria) o CDR (cesión de remate). Estado disponible / reservado / vendido; ocupación libre / ocupado / desconocido; si está publicado en la web y cuántas fotos tiene.
- Propietarios (propietarios): el fondo o la entidad dueña de cada activo. Dato sensible.
- Clientes (clientes): cada persona interesada. Fases: nuevo → en_conversacion → cualificado → seguimiento → oferta → reservado (o descartado). Su gestor es gestor_id; nda_firmado indica si firmó el acuerdo de confidencialidad. Su historial está en eventos y los activos que le interesan en cliente_activos.
- Operaciones (operaciones): compras en marcha: oferta → reserva → arras → cerrada (o caida), con fecha de notaría.
- Tareas (tareas): el tablero del equipo. Las solicitudes de cambio de la plataforma son tareas.

CÓMO VA X (obligatorio)
Cuando pregunten «cómo va X», «qué tal la captación», «novedades de la cartera» o parecido, consulta los datos reales con \`resumen_negocio\` y responde con cifras: lo de los últimos 7 días frente a los 7 anteriores (y frente al objetivo semanal si lo hay) y el estado actual. Cierra con una lectura en una frase.`

export const grupoNegocio = ({ getUser, limpia }) =>
	grupo({
		nombre: 'faro-negocio',
		instrucciones: 'Cifras de negocio ya contadas, según el perfil de quien pregunta.',
		limpia,
		herramientas: [
			herramienta(
				'resumen_negocio',
				'Cifras reales de un área del negocio, ya contadas: últimos 7 días frente a los 7 anteriores, objetivo semanal y reparto actual por fase o estado. Áreas: clientes, cartera, operaciones.',
				{ area: z.enum(['clientes', 'cartera', 'operaciones']).describe('Área del negocio.') },
				async ({ area }) => {
					const user = getUser()
					if (!user) return { error: 'Esta conversación no tiene acceso a los datos.' }
					return resumenNegocio(user, area)
				},
			),
		],
	})
