import { useEffect, useRef, useState } from 'react'
import { MessageCircle, Send, X } from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import useChat from '../../hooks/useChat'
import './ChatWidget.css'

export default function ChatWidget() {
  const { user } = useAuth()
  const { messages, isLoading, error, sendMessage } = useChat()
  const [isOpen, setIsOpen] = useState(false)
  const [input, setInput] = useState('')
  const messagesEndRef = useRef(null)

  useEffect(() => {
    if (isOpen) messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, isOpen])

  if (!user || user.role === 'admin') return null

  const submitMessage = async (event) => {
    event.preventDefault()
    if (isLoading || !input.trim()) return
    const sent = await sendMessage(input)
    if (sent) setInput('')
  }

  return (
    <div className="hm-chat-widget" dir="rtl">
      {isOpen && (
        <section className="hm-chat-panel" role="dialog" aria-modal="false" aria-labelledby="hm-chat-title">
          <header className="hm-chat-header">
            <div>
              <h2 id="hm-chat-title">HM</h2>
              <p>اسألنا عن المنتجات المتاحة</p>
            </div>
            <button type="button" className="hm-chat-close" onClick={() => setIsOpen(false)} aria-label="إغلاق المحادثة">
              <X size={20} />
            </button>
          </header>

          <div className="hm-chat-messages" aria-live="polite">
            {!messages.length && (
              <p className="hm-chat-welcome">أهلاً بك! أنا HM. ابحث عن المنتجات واكتب اسم المنتج حتى لو مش متأكد منه.</p>
            )}
            {messages.map((message) => (
              <div key={message.id} className={`hm-chat-message hm-chat-${message.role}`}>
                {message.content || (isLoading && message.role === 'assistant'
                  ? <span className="hm-chat-typing" aria-label="المساعد يكتب"><i /><i /><i /></span>
                  : null)}
              </div>
            ))}
            {error && <p className="hm-chat-error" role="alert">{error}</p>}
            <div ref={messagesEndRef} />
          </div>

          <form className="hm-chat-form" onSubmit={submitMessage}>
            <textarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  event.currentTarget.form.requestSubmit()
                }
              }}
              maxLength={2000}
              rows={1}
              placeholder="اكتب سؤالك هنا..."
              aria-label="اكتب رسالتك"
              disabled={isLoading}
            />
            <button type="submit" disabled={isLoading || !input.trim()} aria-label="إرسال الرسالة">
              <Send size={18} />
            </button>
          </form>
        </section>
      )}
      <button
        type="button"
        className="hm-chat-toggle"
        onClick={() => setIsOpen((open) => !open)}
        aria-label={isOpen ? 'إغلاق HM' : 'فتح HM'}
        aria-expanded={isOpen}
      >
        {isOpen ? <X size={24} /> : <MessageCircle size={25} />}
      </button>
    </div>
  )
}
