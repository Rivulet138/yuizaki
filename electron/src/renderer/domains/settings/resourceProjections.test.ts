import { describe, expect, it } from 'vitest'
import { buildResourceDownloadOptions, getCancellableResourceIds, getRequiredResourceIds } from './resourceProjections'

const translate = (key: string) => key
const resource = (ready: boolean, requiredOnFirstRun = false) => ({
  ready,
  metadata: { version: '1', requiredOnFirstRun, license: 'MIT', downloadBytes: 10 },
})

describe('resource projections', () => {
  it('combines active resource ids and download progress', () => {
    expect(getCancellableResourceIds(['tts'], [{ resourceId: 'sherpa', phase: 'downloading' } as never, { resourceId: 'tts', phase: 'downloading' } as never])).toEqual(['tts', 'sherpa'])
  })

  it('builds download options and selects required first-run resources', () => {
    const status = {
      sherpaOnline: resource(false, true),
      sherpa: resource(false, true),
      tts: resource(true),
      embedding: resource(false, true),
      soulx: resource(true),
      resumableDownloads: [{ resourceId: 'sherpa', bytesDownloaded: 4, bytesTotal: 10, percent: 40, updatedAt: '' }],
    } as never
    const options = buildResourceDownloadOptions(status, translate)
    expect(options.map(item => item.id)).toEqual(['sherpa_online', 'sherpa', 'tts', 'embedding', 'soulx'])
    expect(options[1].resumable?.percent).toBe(40)
    expect(getRequiredResourceIds(status, [])).toEqual(['sherpa_online', 'sherpa', 'embedding'])
    expect(getRequiredResourceIds(status, ['tts'])).toEqual(['tts'])
  })
})
