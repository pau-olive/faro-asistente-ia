// Ficheros descargables: el asistente puede dejar un Excel de verdad (exceljs) en la carpeta de
// salida del usuario. El chat enseña el enlace; la descarga comprueba que el fichero es de quien
// lo pide y que la ruta no se sale de su carpeta.
import ExcelJS from 'exceljs'
import { existsSync, mkdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { z } from 'zod'

import { DATA_DIR } from '../config.mjs'
import { grupo, herramienta } from './base.mjs'

const SALIDA = join(DATA_DIR, 'salida')

export const nombreSeguro = nombre =>
	String(nombre || 'fichero')
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
		.replace(/[^\w.\-]+/g, '_')
		.replace(/^\.+/, '')
		.slice(-100) || 'fichero'

/** ruta absoluta de un fichero de salida, o null si no es del usuario o no existe */
export const resuelveSalida = (userId, nombre) => {
	if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(userId))) return null
	const base = resolve(SALIDA, userId)
	const abs = resolve(base, nombreSeguro(nombre))
	if (relative(base, abs).startsWith('..') || !existsSync(abs)) return null
	return abs
}

export const crearExcel = async (userId, { titulo, columnas, filas }) => {
	const dir = join(SALIDA, userId)
	mkdirSync(dir, { recursive: true })
	const nombre = `${new Date().toISOString().slice(0, 10)}-${nombreSeguro(titulo).replace(/\.xlsx$/i, '')}.xlsx`
	const libro = new ExcelJS.Workbook()
	libro.creator = 'Faro'
	const hoja = libro.addWorksheet(String(titulo).slice(0, 31) || 'Datos')
	hoja.columns = columnas.map(c => ({ header: c, key: c, width: Math.min(40, Math.max(12, c.length + 4)) }))
	hoja.getRow(1).font = { bold: true }
	hoja.views = [{ state: 'frozen', ySplit: 1 }]
	for (const f of filas) hoja.addRow(Array.isArray(f) ? f : columnas.map(c => f[c]))
	hoja.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columnas.length } }
	await libro.xlsx.writeFile(join(dir, nombre))
	return { fichero: nombre, filas: filas.length, enlace: `/api/fichero/${userId}/${encodeURIComponent(nombre)}` }
}

export const grupoFicheros = ({ getUser }) =>
	grupo({
		nombre: 'faro-ficheros',
		instrucciones: 'Crea ficheros descargables (Excel) para el usuario.',
		herramientas: [
			herramienta(
				'crear_excel',
				'Crea un Excel (.xlsx) descargable con una tabla de datos y devuelve su enlace. Úsala cuando pidan «pásamelo en Excel» o un listado para descargar. Menciona el fichero por su nombre en la respuesta.',
				{
					titulo: z.string().describe('Título corto; da nombre a la hoja y al fichero.'),
					columnas: z.array(z.string()).min(1),
					filas: z.array(z.union([z.array(z.any()), z.record(z.string(), z.any())])).max(5000),
				},
				async args => {
					const user = getUser()
					if (!user) return { error: 'Sin usuario.' }
					return crearExcel(user.id, args)
				},
				{ soloLectura: false },
			),
		],
	})
