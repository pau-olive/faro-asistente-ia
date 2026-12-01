// documentos de contexto por usuario: se suben una vez y acompañan a todas sus
// conversaciones. se guardan en disco para que sobrevivan a un reinicio.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

import { DATA_DIR } from './config.mjs'

const DIR = `${DATA_DIR}/context`
mkdirSync(DIR, { recursive: true })

// un documento gigante se comería el contexto de cada pregunta
const MAX_CHARS = 40_000
const MAX_DOCS = 10

const fileFor = userId => `${DIR}/${encodeURIComponent(userId)}.json`

const load = userId => {
	try {
		return JSON.parse(readFileSync(fileFor(userId), 'utf8'))
	} catch {
		return []
	}
}

const save = (userId, docs) => writeFileSync(fileFor(userId), JSON.stringify(docs))

const asText = attachment => {
	const { type = '', data = '', name = 'documento' } = attachment
	if (type.startsWith('image/') || type === 'application/pdf') {
		// no extraemos texto de binarios aquí: se guarda la referencia para que el
		// usuario sepa que está, pero el contenido útil lo aporta adjuntándolo al chat.
		return `[${name}: archivo ${type}. Pídele al usuario que lo adjunte en el chat si necesitas leerlo.]`
	}
	return Buffer.from(data, 'base64').toString('utf8').slice(0, MAX_CHARS)
}

export const handleContext = ({ action, attachment, id, userId }) => {
	if (!userId) return { error: 'missing_user' }
	let docs = load(userId)

	if (action === 'add' && attachment?.data) {
		if (docs.length >= MAX_DOCS) {
			return { items: docs.map(({ id: i, name }) => ({ id: i, name })), error: 'too_many' }
		}
		docs.push({
			id: randomUUID(),
			name: attachment.name ?? 'documento',
			text: asText(attachment),
		})
		save(userId, docs)
	} else if (action === 'remove' && id) {
		docs = docs.filter(d => d.id !== id)
		save(userId, docs)
	}

	return { items: docs.map(({ id: i, name }) => ({ id: i, name })) }
}

// lo que se inyecta en el system prompt del chat
export const contextDocsFor = userId => {
	const docs = load(userId)
	if (docs.length === 0) return ''
	return docs.map(d => `--- ${d.name} ---\n${d.text}`).join('\n\n')
}
