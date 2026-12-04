export type Content = { id: string; title: string; durationMs: number; url: string }

// Durations measured with ffprobe from the archive.org files (spec D14).
export const CATALOG: Content[] = [
  { id: 'bbb', title: 'Big Buck Bunny', durationMs: 596480, url: '/media/bbb.mp4' },
  { id: 'ed', title: 'Elephants Dream', durationMs: 653824, url: '/media/ed.mp4' },
]

export function findContent(id: string): Content | undefined {
  return CATALOG.find((c) => c.id === id)
}
