import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_INPUT_BINDINGS,
  mergeInputBindingSettings,
  normalizeInputBindingSettings,
  type InputBindingSettings,
  type InputBindingSettingsPatch,
} from '../shared/input-bindings'

const INPUT_BINDINGS_FILENAME = 'input-bindings.json'
const INPUT_BINDINGS_SCHEMA_VERSION = 2

export class InputBindingStore {
  private readonly filePath: string
  private settings: InputBindingSettings

  constructor(storageDir: string) {
    this.filePath = path.join(storageDir, INPUT_BINDINGS_FILENAME)
    this.settings = this.load()
  }

  get(): InputBindingSettings {
    return structuredClone(this.settings)
  }

  update(patch: InputBindingSettingsPatch): InputBindingSettings {
    this.settings = mergeInputBindingSettings(this.settings, patch)
    this.save()
    return this.get()
  }

  reset(): InputBindingSettings {
    this.settings = structuredClone(DEFAULT_INPUT_BINDINGS)
    this.save()
    return this.get()
  }

  private load(): InputBindingSettings {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Record<string, unknown>
      const migrated = normalizeInputBindingSettings(raw)
      if (raw['schemaVersion'] !== INPUT_BINDINGS_SCHEMA_VERSION) {
        // Schema 1 introduced explicit opt-in for the native mouse hook.
        if (raw['schemaVersion'] !== 1) migrated.pushToTalk.enabled = false
        // Replace the original defaults, which can be reserved or occupied on Windows.
        if (migrated.keyboard.toggleVision === 'Control+Alt+V') {
          migrated.keyboard.toggleVision = DEFAULT_INPUT_BINDINGS.keyboard.toggleVision
        }
        if (migrated.keyboard.emergencyStop === 'Control+Shift+Escape') {
          migrated.keyboard.emergencyStop = DEFAULT_INPUT_BINDINGS.keyboard.emergencyStop
        }
        this.settings = migrated
        this.save()
      }
      return migrated
    } catch {
      return structuredClone(DEFAULT_INPUT_BINDINGS)
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const temporaryPath = `${this.filePath}.tmp`
    fs.writeFileSync(temporaryPath, `${JSON.stringify({ schemaVersion: INPUT_BINDINGS_SCHEMA_VERSION, ...this.settings }, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
    fs.renameSync(temporaryPath, this.filePath)
  }
}
