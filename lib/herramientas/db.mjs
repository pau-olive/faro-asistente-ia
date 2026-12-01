// Las consultas a la base de datos, expuestas al modelo como herramientas. TODAS van con la
// identidad del usuario que pregunta (token en Supabase, «RLS emulada» en SQLite), así que el
// asistente no puede enseñar nada que esa persona no viera entrando a la aplicación.
// El token vive fuera de las herramientas: se fija por turno y el modelo nunca lo ve.
import { z } from 'zod'

import { MAX_ROWS } from '../config.mjs'
import { consultarTabla, esquema } from '../datos/index.mjs'
import { tablaPermitida } from '../permisos.mjs'
import { grupo, herramienta } from './base.mjs'

const OPERATORS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in']
const SIN_ACCESO = { error: 'Esa información no está disponible con este perfil.' }

const noExiste = tabla => {
	const parecidas = Object.keys(esquema())
		.filter(t => t.includes(tabla) || tabla.includes(t))
		.slice(0, 8)
	return { error: `La tabla "${tabla}" no existe.`, ...(parecidas.length > 0 && { quizas_querias: parecidas }) }
}

export const grupoDb = ({ getUser, perfil, limpia }) => {
	const sinAcceso = tabla => perfil !== null && !tablaPermitida(tabla, perfil)
	return grupo({
		nombre: 'faro-db',
		instrucciones: 'Base de datos del CRM en solo lectura y con los permisos del usuario que pregunta.',
		limpia,
		herramientas: [
			herramienta(
				'list_tables',
				'Lista las tablas y vistas de la base de datos. Úsala cuando no sepas dónde vive un dato.',
				{ filtro: z.string().optional().describe('Devuelve solo las tablas cuyo nombre contenga este texto.') },
				async ({ filtro }) => {
					const entradas = Object.entries(esquema()).filter(
						([n]) => !sinAcceso(n) && (!filtro || n.includes(filtro.toLowerCase())),
					)
					return {
						total: entradas.length,
						tablas: entradas.map(([nombre, def]) => ({ nombre, tipo: def.kind, columnas: Object.keys(def.columns).length })),
					}
				},
			),
			herramienta(
				'describe_table',
				'Devuelve las columnas y tipos de una tabla. Consúltala antes de lanzar una consulta sobre una tabla que no hayas descrito aún, para no inventar nombres de columna.',
				{ tabla: z.string().describe('Nombre exacto de la tabla o vista.') },
				async ({ tabla }) => {
					if (sinAcceso(tabla)) return SIN_ACCESO
					const def = esquema()[tabla]
					if (!def) return noExiste(tabla)
					return { tabla, tipo: def.kind, columnas: def.columns }
				},
			),
			herramienta(
				'query_table',
				'Consulta filas de una tabla con los permisos del usuario. Pide solo las columnas que necesites.',
				{
					tabla: z.string(),
					columnas: z.array(z.string()).optional(),
					filtros: z
						.array(
							z.object({
								columna: z.string(),
								operador: z.enum(OPERATORS),
								valor: z.any().describe('Lista para "in"; null/true/false para "is".'),
							}),
						)
						.optional()
						.describe('Condiciones combinadas con AND.'),
					orden: z.object({ columna: z.string(), descendente: z.boolean().optional() }).optional(),
					limite: z.number().int().optional().describe(`Por defecto 50, máximo ${MAX_ROWS}.`),
					solo_contar: z.boolean().optional().describe('Devuelve solo el número de filas. Úsalo para preguntas de "cuántos".'),
				},
				async ({ tabla, columnas, filtros, orden, limite, solo_contar: soloContar }) => {
					const user = getUser()
					if (!user) return { error: 'Esta conversación no tiene acceso a la base de datos.' }
					if (sinAcceso(tabla)) return SIN_ACCESO
					const def = esquema()[tabla]
					if (!def) return noExiste(tabla)

					// las columnas se validan contra el esquema ANTES de tocar la base: así el
					// modelo recibe un error útil y no se construye SQL con nombres arbitrarios
					const conocidas = Object.keys(def.columns)
					const desconocidas = [...(columnas ?? []), ...(filtros ?? []).map(f => f?.columna), orden?.columna].filter(
						c => c && !conocidas.includes(c),
					)
					if (desconocidas.length > 0) {
						return {
							error: `Estas columnas no existen en "${tabla}": ${[...new Set(desconocidas)].join(', ')}.`,
							columnas_disponibles: conocidas,
						}
					}

					const tope = Math.min(Number(limite) || 50, MAX_ROWS)
					const r = await consultarTabla(user, { tabla, columnas, filtros, orden, limite: tope, soloContar })
					if (r.error || soloContar) return r
					return {
						filas: r.filas,
						devueltas: r.filas.length,
						nota: r.filas.length >= tope ? 'Se alcanzó el límite de filas: puede haber más resultados.' : undefined,
					}
				},
			),
		],
	})
}
