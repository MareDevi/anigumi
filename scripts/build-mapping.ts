import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compactMappingFromIndex, DEFAULT_MAPPING_URL, loadMapping } from '../src/clients/mapping'

const url = process.env.MAPPING_URL?.trim() || DEFAULT_MAPPING_URL
const index = await loadMapping(url)
const pairs = compactMappingFromIndex(index)

const output = fileURLToPath(new URL('../src/generated/mapping.json', import.meta.url))
await mkdir(dirname(output), { recursive: true })
await writeFile(output, `${JSON.stringify(pairs)}\n`)

console.log(`Wrote ${pairs.length} Bangumi <-> AniList mappings to ${output}`)
