// RAG sobre la documentación interna (procesos, glosario, guías): los .md de
// conocimiento/formacion se trocean por apartado («## ») y se recuperan con BM25. Sin base
// vectorial ni servicios externos: para unas decenas de documentos va sobrado y se explica solo.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

import { CONOCIMIENTO_DIR } from '../config.mjs'
import { indice, puntuar } from '../rag.mjs'
import { grupo, herramienta } from './base.mjs'

const DIR = join(CONOCIMIENTO_DIR, 'formacion')

let cache = null
const trozos = () => {
	const ficheros = readdirSync(DIR).filter(f => f.endsWith('.md')).sort()
	const firma = ficheros.map(f => `${f}:${statSync(join(DIR, f)).mtimeMs}`).join('|')
	if (cache?.firma === firma) return cache
	const lista = []
	for (const f of ficheros) {
		const texto = readFileSync(join(DIR, f), 'utf8')
		const titulo = (texto.match(/^# (.+)$/m) ?? [, f])[1]
		for (const parte of texto.split(/\n(?=## )/)) {
			const apartado = (parte.match(/^## (.+)$/m) ?? [, titulo])[1]
			// los .md van cortados a ~100 columnas: se juntan las líneas de un mismo párrafo
			// (no las de listas ni tablas) para que el texto citado no salga partido
			const cuerpo = parte
				.replace(/^# .+$/m, '')
				.trim()
				.replace(/^(?![#|>-]|\d+\. )(.+)\n(?![\n#|>-]|\d+\. )/gm, '$1 ')
			if (cuerpo.length > 40) lista.push({ fichero: f, titulo, apartado, texto: cuerpo })
		}
	}
	// el título del apartado cuenta doble: suele ser la mejor pista
	cache = { firma, lista, idx: indice(lista.map(t => `${t.apartado} ${t.apartado} ${t.titulo} ${t.texto}`)) }
	return cache
}

export const buscarDocumentacion = (pregunta, k = 3) => {
	const { lista, idx } = trozos()
	return puntuar(idx, pregunta)
		.filter(x => x.s > 0)
		.sort((a, b) => b.s - a.s)
		.slice(0, k)
		.map(x => ({ ...lista[x.i], puntuacion: Number(x.s.toFixed(2)) }))
}

export const grupoDocumentacion = () =>
	grupo({
		nombre: 'faro-docs',
		instrucciones: 'Documentación interna de la empresa: procesos, glosario y guías.',
		herramientas: [
			herramienta(
				'buscar_documentacion',
				'Busca en la documentación interna (procesos, glosario del sector, guías de la plataforma) y devuelve los apartados más relevantes con su fichero. Úsala para preguntas de «qué es», «cómo se hace» o «cuál es el proceso». Cita el documento en la respuesta.',
				{ pregunta: z.string(), k: z.number().int().min(1).max(8).optional() },
				async ({ pregunta, k }) => ({ resultados: buscarDocumentacion(pregunta, k ?? 3) }),
			),
		],
	})
