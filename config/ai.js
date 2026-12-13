const providers = {
  gemini: {
    apiKey: () => process.env.GEMINI_API_KEY?.trim(),
    model: () => process.env.GEMINI_MODEL?.trim() || 'gemini-3.1-flash-lite',
    missingKeyMessage: 'إعداد Gemini غير مكتمل. أضف GEMINI_API_KEY إلى ملف .env.',
  },
  openai: {
    apiKey: () => process.env.OPENAI_API_KEY?.trim(),
    model: () => process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
    missingKeyMessage: 'إعداد OpenAI غير مكتمل. أضف OPENAI_API_KEY إلى ملف .env.',
  },
}

export const getAIConfig = () => {
  const providerName = (process.env.AI_PROVIDER || 'gemini').trim().toLowerCase()
  const provider = providers[providerName]
  if (!provider) throw new Error(`Unsupported AI_PROVIDER: ${providerName}`)

  const apiKey = provider.apiKey()
  if (!apiKey) {
    const error = new Error(provider.missingKeyMessage)
    error.status = 503
    throw error
  }

  return { provider: providerName, apiKey, model: provider.model() }
}
