import { useCallback, useEffect, useRef, useState } from 'react'
import api from '../services/api'

const makeMessageId = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`

export default function useChat() {
  const [messages, setMessages] = useState([])
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState('')
  const controllerRef = useRef(null)

  useEffect(() => () => controllerRef.current?.abort(), [])

  const sendMessage = useCallback(async (value) => {
    const content = value.trim()
    if (!content || controllerRef.current) return false

    const token = localStorage.getItem('hm_token')
    if (!token || token.startsWith('demo-')) {
      setError('يلزم الاتصال بخادم HM وتسجيل الدخول بحساب فعّال لاستخدام المساعد.')
      return false
    }

    const userMessage = { id: makeMessageId(), role: 'user', content }
    const assistantMessage = { id: makeMessageId(), role: 'assistant', content: '' }
    const conversation = [...messages, userMessage]
      .filter((message) => message.content.trim())
      .slice(-12)
      .map(({ role, content: messageContent }) => ({ role, content: messageContent }))
    const controller = new AbortController()
    controllerRef.current = controller
    setError('')
    setIsLoading(true)
    setMessages((current) => [...current, userMessage, assistantMessage])

    try {
      const baseURL = (api.defaults.baseURL || '/api').replace(/\/+$/, '')
      const response = await fetch(`${baseURL}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ messages: conversation }),
        signal: controller.signal,
      })

      if (!response.ok) {
        const result = await response.json().catch(() => null)
        throw new Error(result?.message || 'تعذر إرسال الرسالة. حاول مرة أخرى.')
      }
      if (!response.body) throw new Error('المتصفح لا يدعم استقبال الرد المتدفق.')

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let assistantContent = ''
      const handleEvent = (block) => {
        const data = block.split(/\r?\n/).find((line) => line.startsWith('data:'))?.slice(5).trim()
        if (!data || data === '[DONE]') return
        let event
        try {
          event = JSON.parse(data)
        } catch {
          throw new Error('وصل رد غير صالح من خدمة المحادثة.')
        }
        if (event.error) throw new Error(event.error)
        if (typeof event.text === 'string') {
          assistantContent += event.text
          setMessages((current) => current.map((message) =>
            message.id === assistantMessage.id ? { ...message, content: assistantContent } : message
          ))
        }
      }

      while (true) {
        const { done, value: chunk } = await reader.read()
        if (done) break
        buffer += decoder.decode(chunk, { stream: true })
        const blocks = buffer.split(/\r?\n\r?\n/)
        buffer = blocks.pop() || ''
        for (const block of blocks) handleEvent(block)
      }
      buffer += decoder.decode()
      if (buffer.trim()) handleEvent(buffer)
      if (!assistantContent) throw new Error('لم يصل رد من المساعد. حاول مرة أخرى.')
      return true
    } catch (requestError) {
      if (requestError.name !== 'AbortError') {
        setError(requestError.message || 'تعذر الاتصال بالمساعد. تحقق من اتصالك وحاول مجدداً.')
        setMessages((current) => current.filter((message) =>
          message.id !== assistantMessage.id || message.content
        ))
      }
      return false
    } finally {
      controllerRef.current = null
      setIsLoading(false)
    }
  }, [messages])

  return { messages, isLoading, error, sendMessage }
}
