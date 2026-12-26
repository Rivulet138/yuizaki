import fs from 'node:fs'

export const hasCurrentSherpaOnlineValidation = (modelPath: string, tokensPath: string, validationPath: string): boolean => {
  if (!fs.existsSync(validationPath)) {
    return false
  }
  try {
    const payload = JSON.parse(fs.readFileSync(validationPath, 'utf8')) as {
      format?: string
      model?: { size?: number; mtime_ns?: string }
      tokens?: { size?: number; mtime_ns?: string }
    }
    const modelStat = fs.statSync(modelPath, { bigint: true })
    const tokensStat = fs.statSync(tokensPath, { bigint: true })
    return payload.format === 'sherpa-onnx-online-zipformer2-ctc'
      && BigInt(payload.model?.size ?? -1) === modelStat.size
      && BigInt(payload.model?.mtime_ns ?? '-1') === modelStat.mtimeNs
      && BigInt(payload.tokens?.size ?? -1) === tokensStat.size
      && BigInt(payload.tokens?.mtime_ns ?? '-1') === tokensStat.mtimeNs
  } catch {
    return false
  }

}