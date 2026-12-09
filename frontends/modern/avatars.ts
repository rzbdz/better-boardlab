/**
 * A person's own picture, for the name this browser acts under.
 *
 * There are no accounts: the name is a convention kept in this browser, and so is the picture. It never leaves the
 * page for a third party (no gravatar lookup: a lab is often off the internet and the name is not an address), and it
 * is stored as one small square data URL — the browser resizes and centre-crops what was picked before keeping it, so
 * a 6 MB photo becomes a few kilobytes in `localStorage`.
 */
const KEY = 'boardlab.modern.avatars'
const listeners = new Set<() => void>()

type Book = Record<string, string>

function read(): Book {
  try { const value = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return value && typeof value === 'object' ? value as Book : {} } catch { return {} }
}
function write(book: Book) {
  try { localStorage.setItem(KEY, JSON.stringify(book)) } catch {}
  for (const listener of listeners) listener()
}

/** The picture kept for a person, or null (the initials stand in). */
export function avatarOf(name: string): string | null { return name ? read()[name] ?? null : null }

export function setAvatar(name: string, picture: string | null) {
  if (!name) return
  const book = read()
  if (picture) book[name] = picture
  else delete book[name]
  write(book)
}

/** Redrawn whenever a picture is added or removed (the page is told, so every avatar of that person follows). */
export function onAvatars(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } }

const SIDE = 128

/** Read the picked file, centre-crop it square and shrink it to 128px; `null` if it is not an image this browser can read. */
export async function avatarFromFile(file: File): Promise<string | null> {
  if (!file.type.startsWith('image/')) return null
  const url = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => resolve(element)
      element.onerror = () => reject(new Error('not an image'))
      element.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = SIDE; canvas.height = SIDE
    const context = canvas.getContext('2d')
    if (!context) return null
    const side = Math.min(image.naturalWidth, image.naturalHeight)
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, SIDE, SIDE)
    return canvas.toDataURL('image/webp', 0.86)
  } catch {
    return null
  } finally { URL.revokeObjectURL(url) }
}
