import { createHash, randomUUID } from 'node:crypto'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import { createAdminAssistantPrompt } from '../config/adminAssistant.js'
import { parseProductImport } from '../src/utils/productImport.js'

const orderStatuses = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled']
const clientStatuses = ['pending', 'active', 'suspended', 'rejected']
const confirmationPhrase = 'نعم، أؤكد التغييرات الحساسة'
const allowedProductFields = [
  'name', 'shortDescription', 'description', 'category', 'categories', 'brand', 'stock',
  'available', 'published', 'featured', 'showInOffers', 'promotePopular', 'consumerPrice',
  'prices', 'images', 'tags', 'vendor', 'handle', 'variant', 'unit',
]
const allowedClientFields = ['status', 'tier', 'rejectionReason']
const productStringFields = new Set(['name', 'shortDescription', 'description', 'category', 'brand', 'vendor', 'handle', 'variant', 'unit'])
const productBooleanFields = new Set(['available', 'published', 'featured', 'showInOffers', 'promotePopular'])
const adminAssistantPlans = new Map()
const adminAssistantPlanLifetime = 5 * 60 * 1000

const fail = (status, message) => Object.assign(new Error(message), { status })
const parseJson = (value, label) => {
  try {
    return JSON.parse(value)
  } catch {
    throw fail(500, `تعذر قراءة بيانات ${label} من قاعدة البيانات.`)
  }
}
const cleanString = (value, maxLength, label) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw fail(422, `قيمة ${label} غير صالحة.`)
  }
  return value.trim()
}
const cleanPrice = (value, label) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw fail(422, `قيمة ${label} يجب أن تكون رقماً غير سالب.`)
  }
  return value
}
const auditValue = (value) => typeof value === 'string' ? value : JSON.stringify(value)
const fingerprintCatalog = (rows) => createHash('sha256')
  .update(rows.map((row) => `${row.id}:${row.product_data}`).join('\n'))
  .digest('hex')
const redactContactDetails = (value) => value
  .replace(/[\w.+-]+@[\w.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
  .replace(/(?<![\p{L}\p{N}])\+?\p{Nd}[\p{Nd}\s().-]{8,}\p{Nd}(?![\p{L}\p{N}])/gu, '[REDACTED_PHONE]')
  .replace(/\b(?:sk-[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{20,})\b/g, '[REDACTED_SECRET]')
  .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED_SECRET]')
  .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_SECRET]')
  .replace(/(password|passwd|passcode|api[\s_-]?key|access[\s_-]?token|secret|كلمة المرور|باسورد|مفتاح(?:\s+api)?)\s*(?::|=|is\b|هو|هي)\s*\S+/giu, '$1=[REDACTED_SECRET]')

const normalizeProductUpdates = (updates, product, categories, pendingCategoryNames) => {
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    throw fail(422, 'بيانات تحديث المنتج غير صالحة.')
  }
  const keys = Object.keys(updates)
  if (!keys.length || keys.some((key) => !allowedProductFields.includes(key))) {
    throw fail(422, 'يتضمن تحديث المنتج حقلاً غير مسموح.')
  }
  const normalized = {}
  for (const [field, value] of Object.entries(updates)) {
    if (field === 'name') normalized.name = cleanString(value, 200, 'اسم المنتج')
    if (productStringFields.has(field) && field !== 'name') {
      normalized[field] = cleanString(value, field === 'description' ? 10000 : 1000, field)
      if (field === 'category' && !categories.includes(normalized.category) && !pendingCategoryNames.has(normalized.category)) {
        throw fail(422, 'أضف التصنيف الجديد إلى قائمة الإجراءات قبل إسناده إلى المنتج.')
      }
    }
    if (field === 'categories' || field === 'tags') {
      if (!Array.isArray(value) || value.length > 200 ||
          value.some((entry) => typeof entry !== 'string' || !entry.trim() || entry.trim().length > 120)) {
        throw fail(422, `قائمة ${field} غير صالحة.`)
      }
      normalized[field] = [...new Set(value.map((entry) => entry.trim()))]
      if (field === 'categories' && normalized.categories.some((category) =>
        !categories.includes(category) && !pendingCategoryNames.has(category))) {
        throw fail(422, 'أضف التصنيف الجديد إلى قائمة الإجراءات قبل إسناده إلى المنتج.')
      }
    }
    if (field === 'stock') {
      if (value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
        throw fail(422, 'المخزون يجب أن يكون رقماً غير سالب أو null.')
      }
      normalized.stock = value
    }
    if (productBooleanFields.has(field)) {
      if (typeof value !== 'boolean') throw fail(422, `قيمة ${field} يجب أن تكون منطقية.`)
      normalized[field] = value
    }
    if (field === 'images') {
      if (!Array.isArray(value) || value.length > 10 || value.some((image) =>
        typeof image !== 'string' || image.length > 2048 || !/^https?:\/\/\S+$/i.test(image))) {
        throw fail(422, 'تحديث الصور يقبل حتى 10 روابط HTTP أو HTTPS صالحة.')
      }
      normalized.images = [...new Set(value)]
    }
    if (field === 'consumerPrice') normalized.consumerPrice = cleanPrice(value, 'سعر المستهلك')
    if (field === 'prices') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw fail(422, 'قائمة الأسعار غير صالحة.')
      }
      const priceKeys = Object.keys(value)
      if (!priceKeys.length || priceKeys.some((key) => !['pharmacies', 'wholesale', 'retail', 'list', 'companies'].includes(key))) {
        throw fail(422, 'تتضمن الأسعار شريحة غير مسموح بها.')
      }
      normalized.prices = Object.fromEntries(
        Object.entries(value).map(([tier, price]) => [tier, cleanPrice(price, `سعر ${tier}`)]),
      )
    }
  }

  const before = {}
  for (const field of Object.keys(normalized)) {
    before[field] = field === 'prices'
      ? Object.fromEntries(Object.keys(normalized.prices).map((tier) => [tier, product.prices?.[tier]]))
      : product[field]
  }
  return { updates: normalized, before }
}

const normalizeNewProduct = (input, products, categories) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail(422, 'بيانات المنتج الجديد غير صالحة.')
  const allowedFields = new Set([
    'sku', 'name', 'shortDescription', 'description', 'category', 'categories', 'brand',
    'stock', 'available', 'published', 'featured', 'showInOffers', 'promotePopular',
    'consumerPrice', 'prices', 'images', 'tags', 'vendor', 'handle', 'variant', 'unit',
  ])
  if (Object.keys(input).some((field) => !allowedFields.has(field))) {
    throw fail(422, 'يتضمن المنتج الجديد حقلاً غير مسموح.')
  }
  const sku = cleanString(input.sku, 191, 'SKU')
  if (products.some((product) => String(product.sku).trim().toLowerCase() === sku.toLowerCase())) {
    throw fail(422, `يوجد منتج بالرمز ${sku} بالفعل.`)
  }
  const category = cleanString(input.category, 120, 'التصنيف')
  if (!categories.includes(category)) throw fail(422, 'تصنيف المنتج الجديد يجب أن يكون موجوداً مسبقاً.')
  if (input.categories !== undefined && (!Array.isArray(input.categories) ||
      input.categories.some((name) => typeof name !== 'string' || !name.trim()))) {
    throw fail(422, 'قائمة تصنيفات المنتج الجديد غير صالحة.')
  }
  const prices = input.prices
  if (!prices || typeof prices !== 'object' || Array.isArray(prices) ||
      ['pharmacies', 'wholesale', 'retail', 'list', 'companies'].some((tier) => prices[tier] === undefined)) {
    throw fail(422, 'يجب تحديد أسعار البيع للشرائح الخمس.')
  }
  const product = {
    id: `AI-${randomUUID()}`,
    sku,
    name: cleanString(input.name, 200, 'اسم المنتج'),
    shortDescription: typeof input.shortDescription === 'string' ? input.shortDescription.slice(0, 1000) : '',
    description: typeof input.description === 'string' ? input.description.slice(0, 10000) : '',
    category,
    categories: [...new Set([
      category,
      ...(input.categories || []).map((value) => cleanString(value, 120, 'التصنيف')),
    ])],
    brand: typeof input.brand === 'string' ? input.brand.slice(0, 200) : '',
    stock: input.stock === undefined ? 0 : input.stock,
    available: input.available === undefined ? true : input.available,
    published: input.published === undefined ? true : input.published,
    featured: input.featured === undefined ? false : input.featured,
    showInOffers: input.showInOffers === undefined ? false : input.showInOffers,
    promotePopular: input.promotePopular === undefined ? false : input.promotePopular,
    consumerPrice: cleanPrice(input.consumerPrice, 'سعر المستهلك'),
    prices: Object.fromEntries(
      ['pharmacies', 'wholesale', 'retail', 'list', 'companies']
        .map((tier) => [tier, cleanPrice(prices[tier], `سعر ${tier}`)]),
    ),
    images: input.images === undefined ? [] : input.images,
    tags: input.tags === undefined ? [] : input.tags,
    vendor: typeof input.vendor === 'string' ? input.vendor.slice(0, 200) : '',
    handle: typeof input.handle === 'string' ? input.handle.slice(0, 200) : '',
    variant: typeof input.variant === 'string' ? input.variant.slice(0, 200) : '',
    unit: typeof input.unit === 'string' ? input.unit.slice(0, 60) : 'قطعة',
  }
  if (product.stock !== null && (!Number.isFinite(product.stock) || product.stock < 0)) {
    throw fail(422, 'مخزون المنتج الجديد يجب أن يكون رقماً غير سالب أو null.')
  }
  if (product.categories.some((name) => !categories.includes(name))) {
    throw fail(422, 'كل تصنيفات المنتج الجديد يجب أن تكون موجودة مسبقاً.')
  }
  if ([product.available, product.published, product.featured, product.showInOffers, product.promotePopular]
    .some((value) => typeof value !== 'boolean')) {
    throw fail(422, 'حالة المنتج الجديد غير صالحة.')
  }
  if (!Array.isArray(product.images) || product.images.length > 10 || product.images.some((image) =>
    typeof image !== 'string' || image.length > 2048 || !/^https?:\/\/\S+$/i.test(image))) {
    throw fail(422, 'صور المنتج الجديد يجب أن تكون روابط HTTP أو HTTPS صالحة.')
  }
  if (!Array.isArray(product.tags) || product.tags.length > 200 ||
      product.tags.some((tag) => typeof tag !== 'string' || tag.length > 120)) {
    throw fail(422, 'علامات المنتج الجديد غير صالحة.')
  }
  return product
}

const normalizeClientUpdates = (updates) => {
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    throw fail(422, 'بيانات تحديث الحساب غير صالحة.')
  }
  const keys = Object.keys(updates)
  if (!keys.length || keys.some((key) => !allowedClientFields.includes(key))) {
    throw fail(422, 'يتضمن تحديث الحساب حقلاً غير مسموح.')
  }
  const normalized = {}
  if (updates.status !== undefined) {
    if (!clientStatuses.includes(updates.status)) throw fail(422, 'حالة الحساب غير صحيحة.')
    normalized.status = updates.status
  }
  if (updates.tier !== undefined) {
    if (!['pharmacies', 'wholesale', 'retail', 'list', 'companies'].includes(updates.tier)) {
      throw fail(422, 'الشريحة السعرية غير صحيحة.')
    }
    normalized.tier = updates.tier
  }
  if (updates.rejectionReason !== undefined) {
    if (typeof updates.rejectionReason !== 'string' || updates.rejectionReason.length > 500) {
      throw fail(422, 'سبب الرفض غير صالح.')
    }
    normalized.rejectionReason = updates.rejectionReason.trim()
  }
  return normalized
}

const modelJson = async (config, systemPrompt, messages) => {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 45_000)
  try {
    const endpoint = config.provider === 'gemini'
      ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`
      : 'https://api.openai.com/v1/chat/completions'
    const body = config.provider === 'gemini'
      ? {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: messages.map((message) => ({
            role: message.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: message.content }],
          })),
          generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
        }
      : {
          model: config.model,
          messages: [
            { role: 'system', content: systemPrompt },
            ...messages,
          ],
          response_format: { type: 'json_object' },
          temperature: 0.2,
        }
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.provider === 'openai' ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!response.ok) {
      console.error(`Admin AI provider ${config.provider} returned HTTP ${response.status}`)
      throw fail(502, 'تعذر الحصول على رد من خدمة الذكاء الاصطناعي. حاول مرة أخرى.')
    }
    const data = await response.json()
    const text = config.provider === 'gemini'
      ? data.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('')
      : data.choices?.[0]?.message?.content
    if (typeof text !== 'string' || !text.trim()) {
      throw fail(502, 'أعادت خدمة الذكاء الاصطناعي استجابة فارغة.')
    }
    try {
      return JSON.parse(text)
    } catch {
      throw fail(502, 'تعذر قراءة تنسيق رد خدمة الذكاء الاصطناعي.')
    }
  } catch (error) {
    if (error.name === 'AbortError') throw fail(504, 'استغرق رد خدمة الذكاء الاصطناعي وقتاً طويلاً. حاول مرة أخرى.')
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

export const registerAdminAssistantRoutes = (
  app,
  {
    databasePool,
    authenticate,
    requireAdmin,
    getAIConfig,
    sendApprovalMessages,
    replaceCategories,
    insertProducts,
    validateCatalog,
    syncWooCommerceProducts,
    restoreShopifyProductImages,
  },
) => {
  const assistantLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: 'تم إرسال طلبات كثيرة للمساعد. انتظر دقيقة ثم حاول مرة أخرى.' },
  })
  const storePlan = (planId, plan) => {
    for (const [id, savedPlan] of adminAssistantPlans) {
      if (savedPlan.expiresAt <= Date.now() || savedPlan.adminId === plan.adminId) {
        adminAssistantPlans.delete(id)
      }
    }
    adminAssistantPlans.set(planId, plan)
  }

  app.post(
    '/api/admin/assistant/catalog-preview',
    authenticate,
    requireAdmin,
    assistantLimiter,
    express.raw({ type: '*/*', limit: '10mb' }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body) || !req.body.length) {
        return res.status(400).json({ message: 'اختر ملف منتجات CSV أو Excel صالحاً.' })
      }
      try {
        const { products, categories, errors } = await parseProductImport(req.body)
        if (errors.length) return res.status(422).json({ message: errors.slice(0, 20).join('، ') })
        const validationMessage = validateCatalog({ products, categories })
        if (validationMessage) return res.status(422).json({ message: validationMessage })

        const [productRows, categoryRows] = await Promise.all([
          databasePool.query('SELECT id, product_data FROM products ORDER BY id'),
          databasePool.query('SELECT name FROM categories ORDER BY name'),
        ])
        const currentProducts = productRows[0]
        const currentCategories = categoryRows[0].map((row) => row.name)
        const planId = randomUUID()
        const imageCount = products.filter((product) => product.images.length).length
        storePlan(planId, {
          adminId: req.auth.id,
          actions: [{
            type: 'replace_catalog',
            products,
            categories,
            beforeFingerprint: fingerprintCatalog(currentProducts),
            beforeCategories: currentCategories,
            beforeCount: currentProducts.length,
            label: 'استبدال كامل كتالوج المنتجات من الملف',
            details: [
              `سيُحذف ${currentProducts.length} منتجاً موجوداً ويُضاف ${products.length} منتجاً من الملف.`,
              `التصنيفات: ${currentCategories.length} حالياً، ${categories.length} في الملف.`,
              `صور في المنتجات الجديدة: ${imageCount}. الصور والبيانات غير الموجودة في الملف لن تُحفظ.`,
              'العملاء والطلبات والإشعارات لن تتأثر.',
            ],
          }],
          requiresExtraConfirmation: true,
          expiresAt: Date.now() + adminAssistantPlanLifetime,
          applying: false,
        })
        return res.json({
          reply: `حلّلت الملف بنجاح: ${products.length} منتجاً صالحاً للاستيراد. راجع المعاينة؛ لن يتغير الكتالوج قبل تأكيدك.`,
          plan: {
            id: planId,
            requiresExtraConfirmation: true,
            confirmationPhrase,
            actions: [{
              label: `استبدال كامل الكتالوج (${currentProducts.length} ← ${products.length} منتج)`,
              details: adminAssistantPlans.get(planId).actions[0].details,
            }],
          },
        })
      } catch (error) {
        if (error.status) return res.status(error.status).json({ message: error.message })
        console.error('Admin assistant could not parse the product import file:', error.message)
        return res.status(400).json({ message: 'تعذر قراءة الملف. استخدم CSV أو Excel صالحاً وتحقق من قالب المنتجات.' })
      }
    },
  )

  app.post('/api/admin/assistant', authenticate, requireAdmin, assistantLimiter, async (req, res) => {
    const messages = req.body?.messages
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > 12) {
      return res.status(400).json({ message: 'أرسل من رسالة إلى 12 رسالة للمحادثة.' })
    }
    if (messages.some((message) => !message || !['user', 'assistant'].includes(message.role) ||
        typeof message.content !== 'string' || !message.content.trim() || message.content.length > 2000)) {
      return res.status(400).json({ message: 'تتضمن المحادثة رسالة غير صالحة.' })
    }
    const normalizedMessages = messages.slice(-10).map((message) => ({
      role: message.role,
      content: redactContactDetails(message.content.trim()),
    }))
    if (normalizedMessages[normalizedMessages.length - 1]?.role !== 'user') {
      return res.status(400).json({ message: 'يجب أن تنتهي المحادثة برسالة من المدير.' })
    }

    try {
      const [productRows, categories, clientRows, orderRows, orderSummaryRows, auditRows, unreadNotificationRows] = await Promise.all([
        databasePool.query('SELECT product_data FROM products ORDER BY name, id'),
        databasePool.query('SELECT name FROM categories ORDER BY name'),
        databasePool.query('SELECT id, status, tier, rejection_reason, created_at FROM clients ORDER BY created_at DESC'),
        databasePool.query('SELECT id, status, total, created_at, items FROM orders ORDER BY created_at DESC'),
        databasePool.query(
          "SELECT status, COUNT(*) AS count, SUM(CASE WHEN status IN ('confirmed','shipped','delivered') THEN total ELSE 0 END) AS revenue FROM orders GROUP BY status",
        ),
        databasePool.query('SELECT entity, field, old_value, new_value, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 20'),
        databasePool.query("SELECT COUNT(*) AS count FROM notifications WHERE audience = 'admin' AND is_read = 0"),
      ])
      const products = productRows[0].map((row) => parseJson(row.product_data, 'المنتجات'))
      const categoryNames = categories[0].map((row) => row.name)
      const clients = clientRows[0].map((row) => ({
        id: row.id,
        status: row.status,
        tier: row.tier,
        rejectionReason: row.rejection_reason || '',
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
      }))
      const orders = orderRows[0].map((row) => ({
        id: row.id,
        status: row.status,
        total: Number(row.total),
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
        items: parseJson(row.items, 'الطلبات').map((item) => ({
          productId: item.productId || item.id || '',
          name: item.name || item.productName || '',
          quantity: Number(item.quantity || 0),
        })),
      }))
      const summary = orderSummaryRows[0].reduce((result, row) => {
        result.count += Number(row.count)
        result.revenue += Number(row.revenue || 0)
        return result
      }, { count: 0, revenue: 0 })
      const prompt = createAdminAssistantPrompt(
        { products, categories: categoryNames, clients, orders },
        normalizedMessages,
        {
          orderCount: summary.count,
          orderCounts: orderSummaryRows[0].reduce((counts, row) => {
            counts[row.status] = Number(row.count)
            return counts
          }, {}),
          confirmedRevenue: summary.revenue,
          recentAudit: auditRows[0].map((row) => ({
            entity: redactContactDetails(String(row.entity)),
            field: redactContactDetails(String(row.field)),
            oldValue: redactContactDetails(String(row.old_value || '')),
            newValue: redactContactDetails(String(row.new_value || '')),
          })),
          unreadAdminNotifications: Number(unreadNotificationRows[0][0]?.count || 0),
        },
      )
      const result = await modelJson(getAIConfig(), prompt, normalizedMessages)
      if (!result || typeof result.reply !== 'string' || !result.reply.trim() ||
          !Array.isArray(result.actions) || result.actions.length > 10) {
        throw fail(502, 'أعادت خدمة الذكاء الاصطناعي بيانات غير مكتملة.')
      }

      const proposals = result.actions
      const pendingCategoryNames = new Set(
        proposals
          .flatMap((action) => {
            if (action?.type === 'add_category' && typeof action.name === 'string') return [action.name.trim()]
            if (action?.type === 'rename_category' && typeof action.to === 'string') return [action.to.trim()]
            return []
          }),
      )
      const seenTargets = new Set()
      const plannedActions = []
      for (const proposal of proposals) {
        if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
          throw fail(422, 'اقترح المساعد إجراءً غير صالح.')
        }
        const type = proposal.type
        let action
        if (type === 'update_product' || type === 'delete_product') {
          const id = cleanString(proposal.id, 200, 'معرف المنتج')
          const product = products.find((entry) => String(entry.id) === id)
          if (!product) throw fail(422, `المنتج ${id} غير موجود. لم يتم تطبيق أي تغيير.`)
          if (type === 'update_product') {
            const { updates, before } = normalizeProductUpdates(proposal.updates, product, categoryNames, pendingCategoryNames)
            action = {
              type, id, updates, before,
              label: `تحديث المنتج: ${product.name}`,
              details: Object.entries(updates).map(([field, value]) => {
                const oldValue = before[field]
                const shownValue = field === 'prices'
                  ? Object.entries(value).map(([tier, price]) => `${tier}: ${oldValue[tier]} ← ${price}`).join('، ')
                  : `${oldValue ?? 'غير محدد'} ← ${value ?? 'غير محدد'}`
                return `${field}: ${shownValue}`
              }),
            }
          } else {
            action = {
              type, id, before: { name: product.name },
              label: `حذف المنتج: ${product.name}`,
              details: ['سيُحذف المنتج من الكتالوج.'],
            }
          }
        } else if (type === 'create_product') {
          const product = normalizeNewProduct(proposal.product, products, categoryNames)
          const validationMessage = validateCatalog({
            products: [...products, product],
            categories: [...new Set([...categoryNames, ...product.categories])],
          })
          if (validationMessage) throw fail(422, validationMessage)
          action = {
            type,
            product,
            label: `إضافة المنتج: ${product.name}`,
            details: [
              `SKU: ${product.sku}`,
              `التصنيف: ${product.category}`,
              `المخزون: ${product.stock ?? 'غير محدد'}`,
              `السعر: ${product.consumerPrice}`,
            ],
          }
        } else if (type === 'update_order' || type === 'delete_order') {
          const id = cleanString(proposal.id, 200, 'معرف الطلب')
          const order = orders.find((entry) => String(entry.id) === id)
          if (!order) throw fail(422, `الطلب ${id} غير موجود. لم يتم تطبيق أي تغيير.`)
          if (type === 'update_order') {
            if (!orderStatuses.includes(proposal.status)) throw fail(422, 'حالة الطلب المقترحة غير صحيحة.')
            action = {
              type, id, status: proposal.status, before: { status: order.status },
              label: `تحديث حالة الطلب ${id}`,
              details: [`الحالة: ${order.status} ← ${proposal.status}`],
            }
          } else {
            action = {
              type, id, before: { status: order.status, total: order.total },
              label: `حذف الطلب ${id}`,
              details: [`الإجمالي الحالي: ${order.total}`, 'سيُحذف سجل الطلب نهائياً.'],
            }
          }
        } else if (type === 'update_client' || type === 'delete_client') {
          const id = cleanString(proposal.id, 200, 'معرف العميل')
          const client = clients.find((entry) => String(entry.id) === id)
          if (!client) throw fail(422, `حساب العميل ${id} غير موجود. لم يتم تطبيق أي تغيير.`)
          if (type === 'update_client') {
            const updates = normalizeClientUpdates(proposal.updates)
            action = {
              type, id, updates,
              before: Object.fromEntries(Object.keys(updates).map((field) => [
                field,
                field === 'rejectionReason' ? (client.rejectionReason || '') : client[field],
              ])),
              label: `تحديث حساب العميل ${id}`,
              details: Object.entries(updates).map(([field, value]) => `${field}: ${client[field] ?? '—'} ← ${value || '—'}`),
            }
          } else {
            action = {
              type, id, before: {
                status: client.status,
                tier: client.tier,
                rejectionReason: client.rejectionReason,
              },
              label: `حذف حساب العميل ${id}`,
              details: ['سيُحذف حساب الدخول والإشعارات المرتبطة به، مع الاحتفاظ بسجلات الطلبات.'],
            }
          }
        } else if (type === 'add_category') {
          const name = cleanString(proposal.name, 120, 'اسم التصنيف')
          if (categoryNames.includes(name)) throw fail(422, `التصنيف «${name}» موجود بالفعل.`)
          action = { type, name, before: { categories: categoryNames }, label: `إضافة التصنيف: ${name}`, details: [] }
        } else if (type === 'rename_category') {
          const from = cleanString(proposal.from, 120, 'التصنيف الحالي')
          const to = cleanString(proposal.to, 120, 'اسم التصنيف الجديد')
          if (!categoryNames.includes(from) || categoryNames.includes(to)) {
            throw fail(422, 'التصنيف الحالي غير موجود أو الاسم الجديد مستخدم.')
          }
          const affected = products.filter((product) => product.category === from || product.categories?.includes(from)).length
          action = {
            type, from, to, before: { categories: categoryNames },
            label: `إعادة تسمية التصنيف «${from}»`,
            details: [`الاسم الجديد: ${to}`, `سيُحدّث التصنيف لدى ${affected} منتج.`],
          }
        } else if (type === 'delete_category') {
          const name = cleanString(proposal.name, 120, 'اسم التصنيف')
          const remaining = categoryNames.filter((category) => category !== name)
          if (!categoryNames.includes(name) || !remaining.length) {
            throw fail(422, 'لا يمكن حذف هذا التصنيف أو أن القائمة ستصبح فارغة.')
          }
          const fallback = remaining[0]
          const affected = products.filter((product) => product.category === name || product.categories?.includes(name)).length
          action = {
            type, name, fallback, before: { categories: categoryNames },
            label: `حذف التصنيف: ${name}`,
            details: [`سيُنقل ${affected} منتج إلى «${fallback}».`],
          }
        } else if (type === 'send_notification') {
          if (!['admin', 'client', 'clients'].includes(proposal.audience)) {
            throw fail(422, 'جمهور الإشعار غير صحيح.')
          }
          const message = cleanString(proposal.message, 500, 'نص الإشعار')
          let recipientId = null
          if (proposal.audience === 'client') {
            recipientId = cleanString(proposal.recipientId, 64, 'معرف العميل')
            if (!clients.some((client) => String(client.id) === recipientId)) {
              throw fail(422, 'العميل المستهدف غير موجود.')
            }
          }
          action = {
            type,
            audience: proposal.audience,
            recipientId,
            message,
            label: proposal.audience === 'clients'
              ? 'إرسال إشعار إلى جميع العملاء'
              : proposal.audience === 'client' ? `إرسال إشعار إلى العميل ${recipientId}` : 'إرسال إشعار إلى الإدارة',
            details: [
              message,
              ...(proposal.audience === 'clients' ? [`سيصل الإشعار إلى ${clients.length} حساباً.`] : []),
            ],
          }
        } else if (type === 'mark_notifications_read') {
          action = {
            type,
            label: 'تحديد إشعارات الإدارة كمقروءة',
            details: ['لن تُحذف الإشعارات.'],
          }
        } else if (type === 'sync_woocommerce_products') {
          action = {
            type,
            label: 'مزامنة كتالوج المنتجات من WooCommerce',
            details: ['سيضيف أو يحدّث المنتجات المطابقة حسب SKU، دون حذف منتجات HM غير الموجودة في WooCommerce.'],
          }
        } else if (type === 'restore_product_images') {
          action = {
            type,
            label: 'استعادة صور المنتجات من متجر Shopify',
            details: ['سيحدّث الصور المطابقة ويحذف روابط الصور القديمة المكسورة.'],
          }
        } else {
          throw fail(422, 'اقترح المساعد نوع إجراء غير مسموح.')
        }

        const entityType = action.id
          ? action.type.replace(/^(update|delete)_/, '')
          : action.type === 'replace_catalog' ? 'catalog'
            : action.type === 'create_product' ? 'product'
              : action.type === 'send_notification' || action.type === 'mark_notifications_read' ? 'notifications'
                : ['sync_woocommerce_products', 'restore_product_images'].includes(action.type) ? 'integration'
                  : 'categories'
        const target = `${entityType}:${action.id || 'list'}`
        if (seenTargets.has(target)) throw fail(422, 'تتضمن الخطة أكثر من إجراء متعارض للسجل نفسه.')
        seenTargets.add(target)
        plannedActions.push(action)
      }

      let plan = null
      if (plannedActions.length) {
        const categoryActions = plannedActions.filter((action) => action.type.endsWith('_category'))
        if (categoryActions.length > 1) throw fail(422, 'نفّذ تعديلاً واحداً على قائمة التصنيفات في كل خطة.')
        const externalActions = plannedActions.filter((action) =>
          ['sync_woocommerce_products', 'restore_product_images'].includes(action.type))
        if (externalActions.length && plannedActions.length > 1) {
          throw fail(422, 'نفّذ مزامنة التكامل أو استعادة الصور منفصلة عن باقي الإجراءات.')
        }
        if (categoryActions.some((action) => action.type === 'rename_category' || action.type === 'delete_category') &&
            plannedActions.some((action) => action.type.endsWith('_product'))) {
          throw fail(422, 'نفّذ إعادة تسمية أو حذف التصنيف منفصلاً عن تغييرات المنتجات.')
        }
        const requiresExtraConfirmation = plannedActions.length > 1 ||
          plannedActions.some((action) => action.type.startsWith('delete_') ||
            ['rename_category', 'sync_woocommerce_products', 'restore_product_images'].includes(action.type) ||
            action.audience === 'clients')
        const planId = randomUUID()
        storePlan(planId, {
          adminId: req.auth.id,
          actions: plannedActions,
          requiresExtraConfirmation,
          expiresAt: Date.now() + adminAssistantPlanLifetime,
          applying: false,
        })
        plan = {
          id: planId,
          requiresExtraConfirmation,
          confirmationPhrase: requiresExtraConfirmation ? confirmationPhrase : null,
          actions: plannedActions.map(({ label, details }) => ({ label, details })),
        }
      }
      return res.json({ reply: result.reply.trim().slice(0, 5000), plan })
    } catch (error) {
      if (error.status) return res.status(error.status).json({ message: error.message })
      throw error
    }
  })

  app.post('/api/admin/assistant/apply', authenticate, requireAdmin, async (req, res) => {
    const planId = typeof req.body?.planId === 'string' ? req.body.planId : ''
    const plan = adminAssistantPlans.get(planId)
    if (!plan || plan.adminId !== req.auth.id) {
      return res.status(404).json({ message: 'خطة التعديل غير موجودة أو انتهت صلاحيتها. اطلب معاينة جديدة.' })
    }
    if (plan.expiresAt <= Date.now()) {
      adminAssistantPlans.delete(planId)
      return res.status(410).json({ message: 'انتهت صلاحية المعاينة. اطلب معاينة جديدة قبل التطبيق.' })
    }
    if (plan.applying) return res.status(409).json({ message: 'يجري تطبيق هذه الخطة بالفعل.' })
    if (plan.requiresExtraConfirmation && req.body?.confirmationPhrase !== confirmationPhrase) {
      return res.status(400).json({ message: `اكتب العبارة التالية لتأكيد التغييرات الحساسة: ${confirmationPhrase}` })
    }

    plan.applying = true
    const externalAction = plan.actions[0]
    if (externalAction.type === 'sync_woocommerce_products' || externalAction.type === 'restore_product_images') {
      try {
        const integrationResult = externalAction.type === 'sync_woocommerce_products'
          ? await syncWooCommerceProducts()
          : await restoreShopifyProductImages()
        adminAssistantPlans.delete(planId)
        return res.json({ ok: true, applied: 1, integrationResult })
      } catch (error) {
        plan.applying = false
        if (error.status) return res.status(error.status).json({ message: error.message })
        throw error
      }
    }

    let connection
    let transactionStarted = false
    const auditEntries = []
    const approvedClientIds = []
    const statusLabels = { pending: 'قيد المراجعة', confirmed: 'تم تأكيده', shipped: 'تم شحنه', delivered: 'تم تسليمه', cancelled: 'تم إلغاؤه' }
    try {
      connection = await databasePool.getConnection()
      await connection.beginTransaction()
      transactionStarted = true
      const catalogReplacement = plan.actions.find((action) => action.type === 'replace_catalog')
      const categoryAction = plan.actions.find((action) => action.type.endsWith('_category'))
      const needsProducts = Boolean(catalogReplacement) ||
        plan.actions.some((action) => ['create_product', 'update_product', 'delete_product'].includes(action.type)) ||
        ['rename_category', 'delete_category'].includes(categoryAction?.type)
      const productRows = needsProducts
        ? (await connection.query('SELECT id, product_data FROM products ORDER BY id FOR UPDATE'))[0]
        : []
      let products = productRows.map((row) => parseJson(row.product_data, 'المنتجات'))
      let categories = (await connection.query('SELECT name FROM categories ORDER BY name FOR UPDATE'))[0].map((row) => row.name)
      if (catalogReplacement) {
        if (fingerprintCatalog(productRows) !== catalogReplacement.beforeFingerprint ||
            JSON.stringify(categories) !== JSON.stringify(catalogReplacement.beforeCategories)) {
          throw fail(409, 'تغير الكتالوج أو التصنيفات بعد معاينة الملف. أعد رفع الملف لإنشاء معاينة جديدة.')
        }
        products = catalogReplacement.products
        categories = catalogReplacement.categories
        auditEntries.push([
          'كتالوج المنتجات',
          'استبدال كامل من ملف',
          `${catalogReplacement.beforeCount} منتج`,
          `${products.length} منتج`,
        ])
      }
      if (categoryAction && JSON.stringify(categories) !== JSON.stringify(categoryAction.before.categories)) {
        throw fail(409, 'تغيرت قائمة التصنيفات بعد المعاينة. أعد إنشاء الخطة.')
      }

      if (categoryAction?.type === 'add_category') {
        categories = [...categories, categoryAction.name]
        auditEntries.push(['التصنيفات', 'إضافة تصنيف', '—', categoryAction.name])
      } else if (categoryAction?.type === 'rename_category') {
        categories = categories.map((name) => name === categoryAction.from ? categoryAction.to : name)
        for (const product of products) {
          if (product.category === categoryAction.from) product.category = categoryAction.to
          if (Array.isArray(product.categories)) {
            product.categories = product.categories.map((name) => name === categoryAction.from ? categoryAction.to : name)
          }
        }
        auditEntries.push(['التصنيفات', 'إعادة تسمية', categoryAction.from, categoryAction.to])
      } else if (categoryAction?.type === 'delete_category') {
        categories = categories.filter((name) => name !== categoryAction.name)
        for (const product of products) {
          if (product.category === categoryAction.name) product.category = categoryAction.fallback
          if (Array.isArray(product.categories)) {
            product.categories = [...new Set(product.categories.map((name) => name === categoryAction.name ? categoryAction.fallback : name))]
          }
        }
        auditEntries.push(['التصنيفات', 'حذف تصنيف', categoryAction.name, `نقل المنتجات إلى ${categoryAction.fallback}`])
      }

      for (const action of plan.actions) {
        if (action.type === 'replace_catalog') continue
        if (action.type === 'create_product') {
          if (products.some((product) => String(product.sku).trim().toLowerCase() === action.product.sku.toLowerCase())) {
            throw fail(409, `أصبح SKU ${action.product.sku} مستخدماً بعد المعاينة.`)
          }
          products.push(action.product)
          auditEntries.push([action.product.name, 'إضافة منتج', '—', action.product.sku])
          continue
        }
        if (action.type === 'update_product' || action.type === 'delete_product') {
          const productIndex = products.findIndex((product) => String(product.id) === action.id)
          if (productIndex < 0) throw fail(409, `لم يعد المنتج ${action.id} موجوداً. أعد إنشاء الخطة.`)
          const product = products[productIndex]
          if (action.type === 'delete_product') {
            if (product.name !== action.before.name) throw fail(409, `تغير المنتج ${action.id} بعد المعاينة.`)
            products.splice(productIndex, 1)
            auditEntries.push([product.name, 'حذف المنتج', 'موجود', 'محذوف'])
            continue
          }
          for (const [field, oldValue] of Object.entries(action.before)) {
            if (field === 'prices') {
              for (const [tier, price] of Object.entries(oldValue)) {
                if (product.prices?.[tier] !== price) throw fail(409, `تغير سعر المنتج ${action.id} بعد المعاينة.`)
              }
            } else if (JSON.stringify(product[field]) !== JSON.stringify(oldValue)) {
              throw fail(409, `تغير المنتج ${action.id} بعد المعاينة.`)
            }
          }
          const updated = { ...product, ...action.updates }
          if (action.updates.prices) updated.prices = { ...product.prices, ...action.updates.prices }
          if (action.updates.category && Array.isArray(product.categories)) {
            updated.categories = [...new Set([...product.categories, action.updates.category])]
          }
          products[productIndex] = updated
          for (const [field, value] of Object.entries(action.updates)) {
            auditEntries.push([
              product.name,
              field === 'stock' ? 'المخزون' : field === 'prices' ? 'الأسعار' : field,
              auditValue(action.before[field]),
              auditValue(value),
            ])
          }
        }

        if (action.type === 'update_order' || action.type === 'delete_order') {
          const [rows] = await connection.execute('SELECT id, client_id, status, total, confirmed_at, invoice_number FROM orders WHERE id = ? FOR UPDATE', [action.id])
          const order = rows[0]
          if (!order || order.status !== action.before.status) throw fail(409, `تغير الطلب ${action.id} بعد المعاينة.`)
          if (action.type === 'delete_order') {
            if (Number(order.total) !== action.before.total) throw fail(409, `تغير الطلب ${action.id} بعد المعاينة.`)
            await connection.execute('DELETE FROM orders WHERE id = ?', [action.id])
            auditEntries.push([action.id, 'حذف الطلب', order.status, 'محذوف'])
          } else if (order.status !== action.status) {
            const confirmedAt = action.status === 'confirmed'
              ? (order.confirmed_at || new Date().toISOString().slice(0, 10))
              : order.confirmed_at
            const invoiceNumber = action.status === 'confirmed'
              ? (order.invoice_number || `INV-${order.id}`)
              : order.invoice_number
            await connection.execute(
              'UPDATE orders SET status = ?, confirmed_at = ?, invoice_number = ? WHERE id = ?',
              [action.status, confirmedAt, invoiceNumber, action.id],
            )
            auditEntries.push([action.id, 'حالة الطلب', order.status, action.status])
            await connection.execute(
              'INSERT INTO notifications (id, audience, recipient_id, message, created_at, is_read) VALUES (?, ?, ?, ?, ?, 0)',
              [randomUUID(), 'client', order.client_id, `تم تحديث حالة طلبك ${order.id}: ${statusLabels[action.status]}.`, new Date()],
            )
          }
        }

        if (action.type === 'update_client' || action.type === 'delete_client') {
          const [rows] = await connection.execute(
            'SELECT id, status, tier, rejection_reason FROM clients WHERE id = ? FOR UPDATE',
            [action.id],
          )
          const client = rows[0]
          if (!client) throw fail(409, `لم يعد حساب العميل ${action.id} موجوداً.`)
          if (action.type === 'delete_client') {
            if (client.status !== action.before.status || client.tier !== action.before.tier ||
                (client.rejection_reason || '') !== action.before.rejectionReason) {
              throw fail(409, `تغير حساب العميل ${action.id} بعد المعاينة.`)
            }
            await connection.execute('DELETE FROM notifications WHERE audience = ? AND recipient_id = ?', ['client', action.id])
            await connection.execute('DELETE FROM clients WHERE id = ?', [action.id])
            auditEntries.push([action.id, 'حذف حساب العميل', client.status, 'محذوف'])
          } else {
            for (const [field, oldValue] of Object.entries(action.before)) {
              const currentValue = field === 'rejectionReason' ? (client.rejection_reason || '') : client[field]
              if (currentValue !== oldValue) throw fail(409, `تغير حساب العميل ${action.id} بعد المعاينة.`)
            }
            const assignments = []
            const values = []
            for (const [field, value] of Object.entries(action.updates)) {
              const column = field === 'rejectionReason' ? 'rejection_reason' : field
              assignments.push(`${column} = ?`)
              values.push(value)
              auditEntries.push([action.id, field, auditValue(action.before[field]), auditValue(value)])
            }
            await connection.execute(`UPDATE clients SET ${assignments.join(', ')} WHERE id = ?`, [...values, action.id])
            if (client.status === 'pending' && action.updates.status === 'active') {
              approvedClientIds.push(action.id)
              await connection.execute(
                'INSERT INTO notifications (id, audience, recipient_id, message, created_at, is_read) VALUES (?, ?, ?, ?, ?, 0)',
                [randomUUID(), 'client', action.id, 'تم قبول طلبك. يمكنك الآن تسجيل الدخول إلى بوابة HM للأعمال.', new Date()],
              )
            }
          }
        }
      }

      for (const action of plan.actions) {
        if (action.type === 'send_notification') {
          const createdAt = new Date()
          if (action.audience === 'clients') {
            const [clientRows] = await connection.query('SELECT id FROM clients FOR UPDATE')
            if (!clientRows.length) throw fail(409, 'لا توجد حسابات عملاء لإرسال الإشعار إليها.')
            await connection.query(
              'INSERT INTO notifications (id, audience, recipient_id, message, created_at, is_read) VALUES ?',
              [clientRows.map((client) => [randomUUID(), 'client', client.id, action.message, createdAt, 0])],
            )
            auditEntries.push(['الإشعارات', 'إرسال إلى العملاء', '—', `${clientRows.length} إشعار`])
          } else {
            const [rows] = action.audience === 'client'
              ? await connection.execute('SELECT id FROM clients WHERE id = ? FOR UPDATE', [action.recipientId])
              : [[{ id: null }]]
            if (!rows.length) throw fail(409, 'لم يعد العميل المستهدف موجوداً.')
            await connection.execute(
              'INSERT INTO notifications (id, audience, recipient_id, message, created_at, is_read) VALUES (?, ?, ?, ?, ?, 0)',
              [randomUUID(), action.audience, action.recipientId, action.message, createdAt],
            )
            auditEntries.push([
              'الإشعارات',
              'إرسال إشعار',
              '—',
              action.audience === 'client' ? action.recipientId : 'الإدارة',
            ])
          }
        }
        if (action.type === 'mark_notifications_read') {
          await connection.execute("UPDATE notifications SET is_read = 1 WHERE audience = 'admin'")
          auditEntries.push(['الإشعارات', 'تحديد كمقروء', 'غير مقروء', 'مقروء'])
        }
      }

      if (needsProducts) {
        if (!products.length) throw fail(422, 'لا يمكن حذف آخر منتج في الكتالوج.')
        if (products.length > 5000) throw fail(422, 'تجاوز الكتالوج الحد المسموح به.')
        const validationMessage = validateCatalog({ products, categories })
        if (validationMessage) throw fail(422, validationMessage)
        await connection.query('DELETE FROM products')
        await insertProducts(connection, products)
      }
      if (categoryAction || catalogReplacement) await replaceCategories(connection, categories)
      if (auditEntries.length) {
        const createdAt = new Date()
        await connection.query(
          `INSERT INTO audit_logs (id, actor, entity, field, old_value, new_value, created_at) VALUES ?`,
          [auditEntries.map(([entity, field, oldValue, newValue]) => [
            randomUUID(), 'مدير النظام', entity, field, oldValue, newValue, createdAt,
          ])],
        )
      }
      await connection.commit()
      transactionStarted = false
      adminAssistantPlans.delete(planId)

      const notificationDelivery = []
      for (const id of approvedClientIds) {
        try {
          const [rows] = await databasePool.execute('SELECT id, name, email, phone, status, tier, force_password_change, rejection_reason, created_at FROM clients WHERE id = ?', [id])
          const row = rows[0]
          if (row) {
            notificationDelivery.push(await sendApprovalMessages({
              id: row.id,
              name: row.name,
              email: row.email,
              phone: row.phone,
              status: row.status,
              tier: row.tier,
              forcePasswordChange: Boolean(row.force_password_change),
              rejectionReason: row.rejection_reason,
              createdAt: row.created_at,
            }))
          }
        } catch (error) {
          console.error('Admin assistant changes were applied, but approval message delivery failed:', error.message)
          notificationDelivery.push({ sms: 'failed', whatsapp: 'failed' })
        }
      }
      return res.json({ ok: true, applied: plan.actions.length, notificationDelivery })
    } catch (error) {
      if (transactionStarted) {
        try {
          await connection.rollback()
        } catch (rollbackError) {
          console.error('Admin assistant transaction rollback failed:', rollbackError.message)
        }
      }
      plan.applying = false
      if (error.status) return res.status(error.status).json({ message: error.message })
      throw error
    } finally {
      connection?.release()
    }
  })
}
