import type { RealtimeServerEvent, RealtimeVoiceScope } from './realtime-voice-contract'
import { isRecord, readString } from './realtime-voice-transport'

const MAX_RETIRED_SERVER_IDS = 64

export class RealtimeServerIdentityState {
  private currentResponseId = ''
  private currentInputItemId = ''
  private retiredResponseIds = new Set<string>()
  private retiredInputItemIds = new Set<string>()

  isRetiredInputItem(itemId: string): boolean {
    return this.retiredInputItemIds.has(itemId)
  }

  setCurrentInputItem(itemId: string): void {
    this.currentInputItemId = itemId
  }

  retireInputItem(itemId: string): void {
    this.rememberRetiredId(this.retiredInputItemIds, itemId)
  }

  clearRetired(): void {
    this.retiredResponseIds.clear()
    this.retiredInputItemIds.clear()
  }

  acceptCreatedResponse(
    value: unknown,
    scope: Pick<RealtimeVoiceScope, 'generationId' | 'turnId' | 'requestId' | 'interruptionEpoch'>,
    continuous: boolean,
  ): boolean {
    if (!isRecord(value)) return false
    const responseId = readString(value.id).trim()
    if (responseId && this.retiredResponseIds.has(responseId)) return false
    const metadata = isRecord(value.metadata) ? value.metadata : null
    if (continuous && !metadata) {
      if (responseId) this.currentResponseId = responseId
      return true
    }
    const generationId = readString(metadata?.generation_id).trim()
    const turnId = readString(metadata?.turn_id).trim()
    const requestId = readString(metadata?.request_id).trim()
    const interruptionEpoch = Number(metadata?.interruption_epoch)
    const envelopeVersion = Number(metadata?.envelope_version)
    const mismatched = (
      envelopeVersion !== 1
      || generationId !== scope.generationId
      || turnId !== scope.turnId
      || requestId !== scope.requestId
      || !Number.isFinite(interruptionEpoch)
      || interruptionEpoch !== scope.interruptionEpoch
    )
    if (mismatched) {
      this.rememberRetiredId(this.retiredResponseIds, responseId)
      return false
    }
    if (responseId) this.currentResponseId = responseId
    return true
  }

  matchesCurrentResponse(event: RealtimeServerEvent): boolean {
    const response = isRecord(event.response) ? event.response : null
    const responseId = readString(event.response_id).trim() || readString(response?.id).trim()
    if (!responseId) return true
    if (this.retiredResponseIds.has(responseId)) return false
    if (this.currentResponseId && responseId !== this.currentResponseId) return false
    this.currentResponseId = responseId
    return true
  }

  matchesCurrentInputItem(event: RealtimeServerEvent): boolean {
    const itemId = readString(event.item_id).trim()
    if (!itemId) return true
    if (this.retiredInputItemIds.has(itemId)) return false
    if (this.currentInputItemId && itemId !== this.currentInputItemId) return false
    this.currentInputItemId = itemId
    return true
  }

  retireCurrent(): void {
    this.rememberRetiredId(this.retiredResponseIds, this.currentResponseId)
    this.rememberRetiredId(this.retiredInputItemIds, this.currentInputItemId)
    this.currentResponseId = ''
    this.currentInputItemId = ''
  }

  private rememberRetiredId(target: Set<string>, value: string): void {
    if (!value) return
    target.add(value)
    while (target.size > MAX_RETIRED_SERVER_IDS) {
      const oldest = target.values().next().value
      if (oldest === undefined) break
      target.delete(oldest)
    }
  }

}
