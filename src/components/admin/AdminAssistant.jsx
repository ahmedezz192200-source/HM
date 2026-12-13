import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Bot, Check, Paperclip, Send, Sparkles, X } from 'lucide-react'
import api, { hasRemoteApi } from '../../services/api'

const confirmationPlaceholder = 'اكتب عبارة التأكيد كما تظهر في المعاينة'

export default function AdminAssistant() {
  const queryClient = useQueryClient()
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [plan, setPlan] = useState(null)
  const [confirmationPhrase, setConfirmationPhrase] = useState('')
  const [error, setError] = useState('')
  const [isSending, setIsSending] = useState(false)
  const [isUploading, setIsUploading] = useState(false)
  const [isApplying, setIsApplying] = useState(false)
  const bottomRef = useRef(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, plan, error])

  const sendMessage = async (event) => {
    event.preventDefault()
    const content = input.trim()
    if (!content || isSending || isUploading || !hasRemoteApi) return
    const history = [...messages, { role: 'user', content }]
    setMessages(history)
    setInput('')
    setPlan(null)
    setConfirmationPhrase('')
    setError('')
    setIsSending(true)
    try {
      const { data } = await api.post('/admin/assistant', {
        messages: history
          .filter((message) => message.role === 'user' || message.role === 'assistant')
          .slice(-10),
      })
      setMessages((current) => [...current, { role: 'assistant', content: data.reply }])
      setPlan(data.plan)
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'تعذر الاتصال بمساعد الإدارة. حاول مرة أخرى.')
    } finally {
      setIsSending(false)
    }
  }

  const uploadProductFile = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || isUploading || !hasRemoteApi) return
    if (!/\.(csv|xlsx|xls)$/i.test(file.name)) {
      setError('اختر ملف CSV أو Excel امتداده .csv أو .xlsx أو .xls.')
      return
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('حجم الملف يتجاوز الحد المسموح (10 ميجابايت).')
      return
    }

    setError('')
    setPlan(null)
    setConfirmationPhrase('')
    setIsUploading(true)
    setMessages((current) => [...current, {
      role: 'user',
      content: `أرفقت ملف تحديث المنتجات: ${file.name}`,
    }])
    try {
      const { data } = await api.post('/admin/assistant/catalog-preview', file, {
        headers: { 'Content-Type': 'application/octet-stream' },
        timeout: 120_000,
      })
      setMessages((current) => [...current, { role: 'assistant', content: data.reply }])
      setPlan(data.plan)
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'تعذر تحليل ملف المنتجات. تحقق من الملف وحاول مرة أخرى.')
    } finally {
      setIsUploading(false)
    }
  }

  const applyPlan = async () => {
    if (!plan || isApplying) return
    setIsApplying(true)
    setError('')
    try {
      const { data } = await api.post('/admin/assistant/apply', {
        planId: plan.id,
        ...(plan.requiresExtraConfirmation ? { confirmationPhrase } : {}),
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['products'] }),
        queryClient.invalidateQueries({ queryKey: ['categories'] }),
        queryClient.invalidateQueries({ queryKey: ['clients'] }),
        queryClient.invalidateQueries({ queryKey: ['orders', 'admin'] }),
        queryClient.invalidateQueries({ queryKey: ['audit'] }),
      ])
      setPlan(null)
      setConfirmationPhrase('')
      const integrationResult = data.integrationResult
      const successMessage = integrationResult && 'created' in integrationResult
        ? `تمت المزامنة: ${integrationResult.created} جديد، ${integrationResult.updated} محدّث، ${integrationResult.skippedWithoutSku} بدون SKU.`
        : integrationResult && 'restored' in integrationResult
          ? `تمت استعادة ${integrationResult.restored} صورة، وتحديث ${integrationResult.updated} منتجاً.`
          : data.notificationDelivery?.some((result) => result.sms === 'failed' || result.whatsapp === 'failed')
            ? 'تم تطبيق التغييرات. تعذر إرسال إحدى رسائل قبول الحساب؛ راجع إعدادات SMS وWhatsApp.'
            : 'تم تطبيق التغييرات وتحديث بيانات لوحة التحكم.'
      setMessages((current) => [
        ...current,
        { role: 'assistant', content: successMessage },
      ])
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'تعذر تطبيق التغييرات. لم يتم تأكيد نجاحها.')
    } finally {
      setIsApplying(false)
    }
  }

  const cancelPlan = () => {
    setPlan(null)
    setConfirmationPhrase('')
  }

  return (
    <section className="overflow-hidden rounded-2xl border border-primary/20 bg-white shadow-soft" aria-labelledby="admin-ai-title">
      <header className="flex items-center gap-3 bg-gradient-to-l from-primary/15 via-white to-white p-5">
        <span className="rounded-xl bg-primary p-3 text-white"><Sparkles size={21}/></span>
        <div>
          <h2 id="admin-ai-title" className="font-extrabold">مساعد الإدارة الذكي</h2>
          <p className="mt-1 text-xs text-gray-500">اسأل عن المخزون والطلبات والعملاء، أو اطلب تعديلاً مع معاينة مسبقة.</p>
        </div>
      </header>

      <div className="max-h-[420px] min-h-40 space-y-3 overflow-y-auto p-4" aria-live="polite">
        {!messages.length && (
          <div className="flex gap-3 rounded-xl bg-gray-50 p-4 text-sm text-gray-600">
            <Bot className="shrink-0 text-primary-dark" size={19}/>
            <p>أستطيع إدارة المنتجات والأسعار والتصنيفات والطلبات والعملاء والإشعارات، ومزامنة التكاملات. أرفق CSV أو Excel لاستبدال الكتالوج بعد معاينة وتأكيد إضافي. لا أغير كلمات المرور أو مفاتيح API.</p>
          </div>
        )}
        {messages.map((message, index) => (
          <div
            key={`${index}-${message.role}`}
            className={`max-w-[90%] whitespace-pre-wrap rounded-2xl px-4 py-3 text-sm ${
              message.role === 'user'
                ? 'mr-auto bg-primary text-white'
                : 'ml-auto border border-gray-100 bg-gray-50 text-gray-800'
            }`}
          >
            {message.content}
          </div>
        ))}
        {(isSending || isUploading) && <p className="ml-auto w-fit rounded-xl bg-gray-50 px-4 py-3 text-sm text-gray-500">{isUploading ? 'جارٍ قراءة ملف المنتجات وتجهيز المعاينة...' : 'جارٍ تحليل البيانات...'}</p>}
        {plan && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="font-bold text-amber-950">معاينة التغييرات ({plan.actions.length})</h3>
              <span className="text-xs text-amber-800">تنتهي المعاينة بعد 5 دقائق</span>
            </div>
            <ul className="space-y-3">
              {plan.actions.map((action, index) => (
                <li key={`${action.label}-${index}`} className="rounded-lg bg-white p-3 text-sm">
                  <p className="font-bold">{action.label}</p>
                  {action.details.map((detail) => <p key={detail} className="mt-1 text-gray-600">{detail}</p>)}
                </li>
              ))}
            </ul>
            {plan.requiresExtraConfirmation && (
              <label className="mt-3 block text-sm font-semibold text-amber-950">
                تأكيد إضافي للحذف أو التعديلات المتعددة
                <input
                  value={confirmationPhrase}
                  onChange={(event) => setConfirmationPhrase(event.target.value)}
                  placeholder={confirmationPlaceholder}
                  className="mt-1 w-full rounded-lg border border-amber-300 bg-white px-3 py-2 font-normal"
                />
                <span className="mt-1 block text-xs font-normal text-amber-800">العبارة المطلوبة: {plan.confirmationPhrase}</span>
              </label>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={applyPlan}
                disabled={isApplying || (plan.requiresExtraConfirmation && confirmationPhrase !== plan.confirmationPhrase)}
                className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Check size={16}/>{isApplying ? 'جارٍ التطبيق...' : 'تأكيد وتطبيق'}
              </button>
              <button type="button" onClick={cancelPlan} disabled={isApplying} className="flex items-center gap-2 rounded-lg border bg-white px-4 py-2 text-sm font-bold">
                <X size={16}/>إلغاء
              </button>
            </div>
          </div>
        )}
        {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
        <div ref={bottomRef}/>
      </div>

      <form onSubmit={sendMessage} className="flex gap-2 border-t bg-gray-50 p-3">
        <label className="flex shrink-0 cursor-pointer items-center justify-center rounded-xl border bg-white px-3 text-gray-700 hover:bg-gray-100 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50" title="إرفاق ملف تحديث المنتجات">
          <Paperclip size={18}/>
          <span className="sr-only">إرفاق ملف تحديث المنتجات</span>
          <input
            type="file"
            accept=".csv,.xlsx,.xls,text/csv"
            disabled={!hasRemoteApi || isSending || isUploading || isApplying}
            onChange={uploadProductFile}
            className="hidden"
          />
        </label>
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          disabled={!hasRemoteApi || isSending || isUploading || isApplying}
          maxLength={2000}
          placeholder={hasRemoteApi ? 'مثال: حلل المنتجات منخفضة المخزون' : 'يتطلب تشغيل اتصال خادم API'}
          className="min-w-0 flex-1 rounded-xl border bg-white px-4 py-3 text-sm disabled:bg-gray-100"
          aria-label="رسالة إلى مساعد الإدارة"
        />
        <button
          type="submit"
          disabled={!input.trim() || !hasRemoteApi || isSending || isUploading || isApplying}
          className="flex shrink-0 items-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Send size={16}/><span className="hidden sm:inline">إرسال</span>
        </button>
      </form>
    </section>
  )
}
