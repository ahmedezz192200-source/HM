import cors from 'cors'
import 'dotenv/config'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import bcrypt from 'bcryptjs'
import mysql from 'mysql2/promise'
import jwt from 'jsonwebtoken'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { getAIConfig } from '../config/ai.js'
import { registerAdminAssistantRoutes } from './adminAssistant.js'
import { createAssistantTextSanitizer } from './assistantText.js'
import { createSystemPrompt } from '../config/systemPrompt.js'

const requiredEnvironment = ['DB_NAME', 'ADMIN_EMAIL', 'ADMIN_PHONE', 'ADMIN_PASSWORD', 'JWT_SECRET']
const missingEnvironment = requiredEnvironment.filter((key) => !process.env[key])
if (missingEnvironment.length) {
  throw new Error(`Missing required environment variables: ${missingEnvironment.join(', ')}`)
}
if (process.env.JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must contain at least 32 characters')
}

const port = Number(process.env.PORT) || 4000
const databaseName = process.env.DB_NAME
const allowedOrigins = new Set(
  (process.env.CLIENT_ORIGINS || 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
)
const app = express()
const databasePool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: databaseName,
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_CONNECTION_LIMIT) || 10,
  queueLimit: 0,
  charset: 'utf8mb4',
  ...(process.env.DB_SSL === 'true' ? { ssl: { rejectUnauthorized: true } } : {}),
})
const tiers = ['pharmacies', 'wholesale', 'retail', 'list', 'companies']
const maximumProducts = 5000
const wooStoreUrl = process.env.WOOCOMMERCE_STORE_URL?.trim().replace(/\/+$/, '')
const wooConsumerKey = process.env.WOOCOMMERCE_CONSUMER_KEY
const wooConsumerSecret = process.env.WOOCOMMERCE_CONSUMER_SECRET

const safeEqual = (leftValue, rightValue) => {
  const left = Buffer.from(leftValue)
  const right = Buffer.from(rightValue)
  return left.length === right.length && timingSafeEqual(left, right)
}
const normalizePhone = (value) => {
  const input = String(value).trim()
  let digits = input.replace(/\D/g, '')
  if (input.startsWith('+')) return `+${digits}`
  if (digits.startsWith('00')) return `+${digits.slice(2)}`
  if (digits.startsWith('20')) return `+${digits}`
  if (digits.startsWith('0')) return `+20${digits.slice(1)}`
  return `+${digits}`
}
if (!normalizePhone(process.env.ADMIN_PHONE)) {
  throw new Error('ADMIN_PHONE must contain a valid phone number')
}

const isValidPhone = (phone) => /^\+[1-9]\d{7,14}$/.test(phone)

const sendTwilioMessage = async ({ from, to, body }) => {
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim()
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim()
  if (!accountSid || !authToken || !from) return 'not_configured'
  if (!isValidPhone(to)) return 'invalid_phone'

  const form = new URLSearchParams({ From: from, To: to, Body: body })
  try {
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form,
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) {
      console.error(`Twilio ${from.startsWith('whatsapp:') ? 'WhatsApp' : 'SMS'} send failed with status ${response.status}`)
      return 'failed'
    }
    return 'sent'
  } catch (error) {
    console.error(`Twilio ${from.startsWith('whatsapp:') ? 'WhatsApp' : 'SMS'} send failed:`, error.message)
    return 'failed'
  }
}

const sendApprovalMessages = async (client) => {
  const message = 'تم قبول طلب إنشاء حسابك في بوابة HM للأعمال. يمكنك الآن تسجيل الدخول باستخدام رقم هاتفك وكلمة المرور.'
  const [sms, whatsapp] = await Promise.all([
    sendTwilioMessage({ from: process.env.TWILIO_SMS_FROM?.trim(), to: client.phone, body: message }),
    sendTwilioMessage({
      from: process.env.TWILIO_WHATSAPP_FROM?.trim(),
      to: `whatsapp:${client.phone}`,
      body: message,
    }),
  ])
  return { sms, whatsapp }
}

const getCatalogProducts = async () => {
  const [rows] = await databasePool.query('SELECT product_data FROM products ORDER BY name, id')
  return rows.map((row) => JSON.parse(row.product_data))
}

const getChatbotProducts = async (tier) => {
  const products = await getCatalogProducts()
  return products
    .filter((product) => product.published !== false &&
      product.available !== false &&
      (product.stock === null || product.stock === undefined || Number(product.stock) > 0))
    .map((product) => ({
      sku: product.sku,
      name: product.name,
      category: product.category,
      brand: product.brand,
      shortDescription: product.shortDescription,
      description: product.description,
      tags: product.tags,
      stock: product.stock,
      price: product.prices?.[tier] ?? product.prices?.list ?? product.consumerPrice,
      images: product.images,
      published: product.published,
      available: product.available,
    }))
}

const decodeXml = (value) => value
  .replaceAll('&amp;', '&')
  .replaceAll('&lt;', '<')
  .replaceAll('&gt;', '>')
  .replaceAll('&quot;', '"')
  .replaceAll('&apos;', "'")

const fetchShopifyProductImages = async () => {
  const sourceOrigin = 'https://hawaacosmetics.com'
  const fetchXml = async (url) => {
    const response = await fetch(url, {
      headers: { Accept: 'application/xml' },
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok) throw new Error(`Shopify image sitemap returned HTTP ${response.status}.`)
    const xml = await response.text()
    if (Buffer.byteLength(xml, 'utf8') > 5 * 1024 * 1024) throw new Error('Shopify image sitemap exceeds the allowed size.')
    return xml
  }

  const indexXml = await fetchXml(`${sourceOrigin}/sitemap.xml`)
  const sitemaps = [...indexXml.matchAll(/<loc>([\s\S]*?)<\/loc>/g)]
    .map((match) => decodeXml(match[1].trim()))
    .filter((url) => {
      try {
        const parsed = new URL(url)
        return parsed.origin === sourceOrigin && /^\/sitemap_products_\d+\.xml$/.test(parsed.pathname)
      } catch {
        return false
      }
    })
  if (!sitemaps.length || sitemaps.length > 20) throw new Error('Shopify product image sitemaps are missing or invalid.')

  const imageMap = new Map()
  for (const sitemapUrl of sitemaps) {
    const sitemapXml = await fetchXml(sitemapUrl)
    for (const match of sitemapXml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
      const block = match[1]
      const productUrl = block.match(/<loc>([\s\S]*?)<\/loc>/)?.[1]
      const productId = decodeXml(productUrl || '').match(/\/products\/wc-(\d+)(?:[/?#]|$)/i)?.[1]
      if (!productId) continue

      const images = [...block.matchAll(/<image:loc>([\s\S]*?)<\/image:loc>/g)]
        .map((image) => decodeXml(image[1].trim()))
        .filter((image) => {
          try {
            return new URL(image).origin === 'https://cdn.shopify.com'
          } catch {
            return false
          }
        })
      if (images.length) imageMap.set(productId, [...new Set(images)].slice(0, 10))
    }
  }
  if (!imageMap.size) throw new Error('Shopify sitemaps did not contain usable product images.')
  return imageMap
}

const getCategories = async () => {
  const [rows] = await databasePool.query('SELECT name FROM categories ORDER BY name')
  return rows.map((row) => row.name)
}

const getClientById = async (id) => {
  const [rows] = await databasePool.execute('SELECT * FROM clients WHERE id = ? LIMIT 1', [id])
  const row = rows[0]
  return row ? {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    passwordHash: row.password_hash,
    status: row.status,
    tier: row.tier,
    forcePasswordChange: Boolean(row.force_password_change),
    rejectionReason: row.rejection_reason,
    createdAt: row.created_at,
  } : null
}

const getClientByEmail = async (email) => {
  const [rows] = await databasePool.execute('SELECT * FROM clients WHERE email = ? LIMIT 1', [email])
  const row = rows[0]
  return row ? {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    passwordHash: row.password_hash,
    status: row.status,
    tier: row.tier,
    forcePasswordChange: Boolean(row.force_password_change),
    rejectionReason: row.rejection_reason,
    createdAt: row.created_at,
  } : null
}

const getClientByPhone = async (phone) => {
  const canonicalPhone = normalizePhone(phone)
  const digits = canonicalPhone.slice(1)
  const nationalPhone = digits.startsWith('20') ? `0${digits.slice(2)}` : digits
  const [rows] = await databasePool.execute(
    'SELECT * FROM clients WHERE phone IN (?, ?, ?) LIMIT 1',
    [canonicalPhone, digits, nationalPhone],
  )
  const row = rows[0]
  return row ? {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    passwordHash: row.password_hash,
    status: row.status,
    tier: row.tier,
    forcePasswordChange: Boolean(row.force_password_change),
    rejectionReason: row.rejection_reason,
    createdAt: row.created_at,
  } : null
}

const toPublicClient = (client) => ({
  id: client.id,
  name: client.name,
  email: client.email,
  phone: client.phone,
  status: client.status,
  tier: client.tier,
  forcePasswordChange: Boolean(client.forcePasswordChange),
  rejectionReason: client.rejectionReason || '',
  createdAt: client.createdAt instanceof Date ? client.createdAt.toISOString().slice(0, 10) : client.createdAt,
})

const replaceCategories = async (connection, categories) => {
  await connection.query('DELETE FROM categories')
  if (categories.length) {
    await connection.query(
      'INSERT INTO categories (name) VALUES ?',
      [categories.map((name) => [name])],
    )
  }
}

const insertProducts = async (connection, products) => {
  const batchSize = 100
  for (let index = 0; index < products.length; index += batchSize) {
    const batch = products.slice(index, index + batchSize)
    const values = batch.map((product) => [
      String(product.id),
      String(product.sku),
      String(product.name),
      String(product.category || ''),
      Number(product.stock ?? 0),
      product.stock === null || product.stock === undefined ? 1 : 0,
      Number(product.consumerPrice),
      Number(product.prices.pharmacies),
      Number(product.prices.wholesale),
      Number(product.prices.retail),
      Number(product.prices.list),
      Number(product.prices.companies),
      product.published ? 1 : 0,
      product.available ? 1 : 0,
      JSON.stringify(product),
    ])
    await connection.query(
      `INSERT INTO products
        (id, sku, name, category, stock, stock_unlimited, consumer_price,
         price_pharmacies, price_wholesale, price_retail, price_list, price_companies,
         published, available, product_data)
       VALUES ?`,
      [values],
    )
  }
}

const validateCatalog = ({ products, categories }) => {
  if (!Array.isArray(products) || products.length === 0 || products.length > maximumProducts) {
    return 'يجب أن يحتوي الملف على منتجات، وبحد أقصى 5000 منتج.'
  }
  if (!Array.isArray(categories) || categories.some((category) => typeof category !== 'string' || !category.trim())) {
    return 'قائمة التصنيفات غير صحيحة.'
  }

  const ids = new Set()
  const skus = new Set()
  for (const product of products) {
    if (!product || typeof product !== 'object' || Array.isArray(product)) return 'يوجد صف منتج غير صالح.'
    const id = String(product.id || '').trim()
    const sku = String(product.sku || '').trim().toLowerCase()
    if (!id || !sku || !String(product.name || '').trim()) return 'كل منتج يحتاج إلى معرف وSKU واسم.'
    if (ids.has(id)) return `معرف المنتج مكرر: ${id}`
    if (skus.has(sku)) return `رمز SKU مكرر: ${product.sku}`
    ids.add(id)
    skus.add(sku)

    if (!Number.isFinite(Number(product.consumerPrice)) || Number(product.consumerPrice) < 0) {
      return `سعر المستهلك غير صالح للمنتج ${product.name}.`
    }
    if (!product.prices || tiers.some((tier) => !Number.isFinite(Number(product.prices[tier])) || Number(product.prices[tier]) < 0)) {
      return `أسعار البيع غير مكتملة أو غير صالحة للمنتج ${product.name}.`
    }
    if (product.stock !== null && product.stock !== undefined && (!Number.isFinite(Number(product.stock)) || Number(product.stock) < 0)) {
      return `المخزون غير صالح للمنتج ${product.name}.`
    }
  }
  return null
}

const syncWooCommerceProducts = async () => {
  if (!wooConfigured()) {
    const error = new Error('أضف رابط متجر WooCommerce ومفاتيح REST API إلى ملف .env ثم أعد تشغيل الخادم.')
    error.status = 503
    throw error
  }
  if (!/^https:\/\//i.test(wooStoreUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(wooStoreUrl)) {
    const error = new Error('يجب أن يستخدم رابط متجر WooCommerce اتصال HTTPS.')
    error.status = 503
    throw error
  }

  try {
    const wooProducts = []
    for (let page = 1; ; page += 1) {
      const batch = await wooRequest(`products?status=publish&per_page=100&page=${page}`)
      if (!Array.isArray(batch)) {
        const error = new Error('أعاد WooCommerce استجابة غير متوقعة لقائمة المنتجات.')
        error.status = 502
        throw error
      }
      wooProducts.push(...batch)
      if (wooProducts.length > maximumProducts) {
        const error = new Error(`كتالوج WooCommerce يتجاوز الحد المسموح (${maximumProducts} منتج).`)
        error.status = 413
        throw error
      }
      if (batch.length < 100) break
    }

    const productsWithSku = wooProducts.filter((product) => String(product.sku || '').trim())
    if (!productsWithSku.length) {
      const error = new Error('لم يتم العثور على منتجات منشورة لها SKU في متجر WooCommerce.')
      error.status = 422
      throw error
    }

    const currentProducts = await getCatalogProducts()
    const currentBySku = new Map(currentProducts.map((product) => [String(product.sku).trim().toLowerCase(), product]))
    const seenSkus = new Set()
    const syncedProducts = []
    let created = 0
    let updated = 0
    for (const wooProduct of productsWithSku) {
      const sku = String(wooProduct.sku).trim()
      const normalizedSku = sku.toLowerCase()
      if (seenSkus.has(normalizedSku)) {
        const error = new Error(`يوجد أكثر من منتج في WooCommerce برمز SKU: ${sku}`)
        error.status = 422
        throw error
      }
      seenSkus.add(normalizedSku)

      const current = currentBySku.get(normalizedSku)
      const initialPrice = Number.parseFloat(wooProduct.regular_price || wooProduct.price || '0')
      const price = Number.isFinite(initialPrice) && initialPrice >= 0 ? initialPrice : 0
      const wooCategories = Array.isArray(wooProduct.categories)
        ? wooProduct.categories.map((category) => String(category.name || '').trim()).filter(Boolean)
        : []
      const stockQuantity = Number(wooProduct.stock_quantity)
      const isStockManaged = Boolean(wooProduct.manage_stock)
      const syncedProduct = {
        ...(current || {}),
        id: current?.id || `WOO-${wooProduct.id}`,
        sku,
        name: String(wooProduct.name || current?.name || '').trim(),
        shortDescription: String(wooProduct.short_description || current?.shortDescription || ''),
        description: String(wooProduct.description || current?.description || ''),
        category: wooCategories[0] || current?.category || '',
        categories: wooCategories.length ? wooCategories : (current?.categories || []),
        images: Array.isArray(wooProduct.images)
          ? wooProduct.images.map((image) => String(image.src || '').trim()).filter(Boolean)
          : (current?.images || []),
        stock: isStockManaged && Number.isFinite(stockQuantity) ? stockQuantity : null,
        available: wooProduct.stock_status !== 'outofstock',
        published: wooProduct.status === 'publish',
        featured: Boolean(wooProduct.featured),
        consumerPrice: current ? Number(current.consumerPrice || 0) : price,
        prices: current?.prices || Object.fromEntries(tiers.map((tier) => [tier, price])),
        unit: current?.unit || 'قطعة',
      }
      if (!syncedProduct.name) continue
      syncedProducts.push(syncedProduct)
      if (current) updated += 1
      else created += 1
    }

    const mergedBySku = new Map(currentProducts.map((product) => [String(product.sku).trim().toLowerCase(), product]))
    for (const product of syncedProducts) mergedBySku.set(String(product.sku).trim().toLowerCase(), product)
    const mergedProducts = [...mergedBySku.values()]
    if (mergedProducts.length > maximumProducts) {
      const error = new Error(`سيؤدي الدمج إلى تجاوز الحد المسموح (${maximumProducts} منتج).`)
      error.status = 413
      throw error
    }
    const categories = [...new Set([
      ...(await getCategories()),
      ...syncedProducts.flatMap((product) => product.categories || []),
    ])]
    const validationMessage = validateCatalog({ products: mergedProducts, categories })
    if (validationMessage) {
      const error = new Error(validationMessage)
      error.status = 422
      throw error
    }

    const connection = await databasePool.getConnection()
    try {
      await connection.beginTransaction()
      await connection.query('DELETE FROM products')
      await replaceCategories(connection, categories)
      await insertProducts(connection, mergedProducts)
      await connection.commit()
    } catch (error) {
      await connection.rollback()
      throw error
    } finally {
      connection.release()
    }

    return {
      count: syncedProducts.length,
      created,
      updated,
      skippedWithoutSku: wooProducts.length - productsWithSku.length,
    }
  } catch (error) {
    console.error('WooCommerce product sync failed:', { code: error.code || 'request_failed', status: error.status || 502 })
    if ([401, 403].includes(error.status)) {
      const failure = new Error('WooCommerce رفض الاتصال. تحقق من صلاحيات مفاتيح REST API.')
      failure.status = 502
      throw failure
    }
    if (error.status === 404) {
      const failure = new Error('تعذر العثور على WooCommerce REST API. تحقق من رابط المتجر وإعدادات WordPress.')
      failure.status = 502
      throw failure
    }
    if (error.status && error.status !== 500) throw error
    const failure = new Error('تعذرت مزامنة المنتجات من WooCommerce. لم يتم تغيير الكتالوج.')
    failure.status = 502
    throw failure
  }
}

const restoreShopifyProductImages = async () => {
  let imageMap
  try {
    imageMap = await fetchShopifyProductImages()
  } catch (error) {
    console.error('Unable to fetch Shopify product images:', error.message)
    const failure = new Error('تعذر تحميل صور المنتجات من المتجر حالياً. لم يتم تغيير قاعدة البيانات.')
    failure.status = 502
    throw failure
  }

  const legacyImagePattern = /^https?:\/\/(?:www\.)?hawaacosmetics\.com\/wp-content\/uploads\//i
  const connection = await databasePool.getConnection()
  let updated = 0
  let restored = 0
  let clearedBroken = 0
  try {
    await connection.beginTransaction()
    const [rows] = await connection.query('SELECT id, product_data FROM products')
    for (const row of rows) {
      const product = JSON.parse(row.product_data)
      const currentImages = Array.isArray(product.images) ? product.images : []
      const productId = String(row.id).match(/^(\d+)$/)?.[1]
      const shopifyImages = productId ? imageMap.get(productId) : null
      const uploadedImages = currentImages.filter((image) => typeof image === 'string' && image.startsWith('data:image/'))
      const nextImages = shopifyImages
        ? [...new Set([...uploadedImages, ...shopifyImages])].slice(0, 10)
        : currentImages.filter((image) => typeof image !== 'string' || !legacyImagePattern.test(image))

      if (JSON.stringify(currentImages) === JSON.stringify(nextImages)) continue
      if (shopifyImages) restored += shopifyImages.length
      else if (currentImages.some((image) => typeof image === 'string' && legacyImagePattern.test(image))) clearedBroken++
      product.images = nextImages
      await connection.execute('UPDATE products SET product_data = ? WHERE id = ?', [JSON.stringify(product), row.id])
      updated++
    }
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }

  return {
    productsInShopifySitemap: imageMap.size,
    updated,
    restored,
    clearedBroken,
  }
}

app.disable('x-powered-by')
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true)
    const error = new Error('Origin is not allowed')
    error.status = 403
    callback(error)
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}))
app.use(express.json({ limit: '12mb' }))

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'محاولات دخول كثيرة. حاول مرة أخرى بعد قليل.' },
})

const registrationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'طلبات تسجيل كثيرة. حاول مرة أخرى بعد قليل.' },
})

const orderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'تم إرسال طلبات كثيرة. حاول مرة أخرى بعد قليل.' },
})

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 12,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'تم إرسال رسائل كثيرة. انتظر دقيقة ثم حاول مرة أخرى.' },
})

const authenticate = async (req, res, next) => {
  const authorization = req.get('authorization') || ''
  const [scheme, token] = authorization.split(' ')
  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ message: 'سجل الدخول أولاً لمتابعة استخدام الموقع.' })
  }
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET, {
      issuer: 'hm-b2b-api',
      audience: 'hm-users',
    })
    if (payload.role === 'admin' && payload.sub === process.env.ADMIN_EMAIL.trim().toLowerCase()) {
      req.auth = { id: payload.sub, role: 'admin' }
      return next()
    }
    if (payload.role === 'client') {
      const client = await getClientById(payload.sub)
      if (!client || client.status !== 'active') {
        return res.status(403).json({ message: 'الحساب غير مفعل حالياً. تواصل مع الإدارة.' })
      }
      req.auth = { id: client.id, role: 'client', tier: client.tier }
      return next()
    }
    return res.status(401).json({ message: 'جلسة الدخول غير صالحة.' })
  } catch (error) {
    if (error.name !== 'JsonWebTokenError' && error.name !== 'TokenExpiredError') return next(error)
    return res.status(401).json({ message: 'انتهت صلاحية الجلسة. سجل الدخول مرة أخرى.' })
  }
}

const requireAdmin = (req, res, next) => {
  if (req.auth?.role !== 'admin') {
    return res.status(403).json({ message: 'هذه العملية متاحة للمدير فقط.' })
  }
  return next()
}

const requireClient = (req, res, next) => {
  if (req.auth?.role !== 'client') {
    return res.status(403).json({ message: 'هذه العملية متاحة لحساب العميل فقط.' })
  }
  return next()
}

registerAdminAssistantRoutes(app, {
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
})

const issueToken = (subject, role) => jwt.sign({ role }, process.env.JWT_SECRET, {
  subject: String(subject),
  expiresIn: '12h',
  issuer: 'hm-b2b-api',
  audience: 'hm-users',
})

const clientStatusMessage = (client) => {
  if (client.status === 'pending') return 'حسابك قيد المراجعة. سنبلغك فور اعتمادك.'
  if (client.status === 'suspended') return 'تم إيقاف حسابك مؤقتاً. يرجى التواصل مع الدعم.'
  if (client.status === 'rejected') return `تعذر اعتماد الحساب: ${client.rejectionReason || 'يرجى التواصل مع الدعم.'}`
  return null
}

const wooConfigured = () => Boolean(wooStoreUrl && wooConsumerKey && wooConsumerSecret)

const wooRequest = async (endpoint, options = {}) => {
  const url = new URL(`/wp-json/wc/v3/${endpoint}`, wooStoreUrl)
  const authorization = Buffer.from(`${wooConsumerKey}:${wooConsumerSecret}`).toString('base64')
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Basic ${authorization}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
    signal: AbortSignal.timeout(20_000),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    const error = new Error('WooCommerce request failed')
    error.status = response.status
    error.code = data?.code || 'woocommerce_request_failed'
    throw error
  }
  return data
}

const createWooOrder = async ({ client, customer, address, notes, items }) => {
  if (!wooConfigured()) {
    const error = new Error('WooCommerce is not configured')
    error.status = 503
    error.code = 'woocommerce_not_configured'
    throw error
  }
  if (!/^https:\/\//i.test(wooStoreUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(wooStoreUrl)) {
    const error = new Error('WooCommerce URL must use HTTPS')
    error.status = 503
    error.code = 'woocommerce_invalid_url'
    throw error
  }

  const catalogProducts = new Map((await getCatalogProducts()).map((product) => [String(product.id), product]))
  if (!items.length || items.length > 100) {
    const error = new Error('Invalid item count')
    error.status = 400
    error.code = 'invalid_order_items'
    throw error
  }

  const resolvedItems = await Promise.all(items.map(async (item) => {
    const id = String(item?.productId || '').trim()
    const quantity = Number(item?.quantity)
    const product = catalogProducts.get(id)
    if (!product || !product.published || !product.available || !product.sku || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
      const error = new Error('Invalid order item')
      error.status = 400
      error.code = 'invalid_order_item'
      throw error
    }
    const price = Number(product.prices?.[client.tier])
    if (!Number.isFinite(price) || price < 0) {
      const error = new Error('Invalid catalog price')
      error.status = 400
      error.code = 'invalid_catalog_price'
      throw error
    }

    const matchingProducts = await wooRequest(`products?sku=${encodeURIComponent(product.sku)}`)
    const wooProduct = matchingProducts.find((entry) => String(entry.sku).toLowerCase() === String(product.sku).toLowerCase())
    if (!wooProduct?.id) {
      const error = new Error('WooCommerce product was not found')
      error.status = 422
      error.code = 'woocommerce_product_not_found'
      throw error
    }

    const total = (price * quantity).toFixed(2)
    return {
      wooLineItem: { product_id: wooProduct.id, quantity, subtotal: total, total, taxes: [] },
      orderItem: { productId: id, name: product.name, quantity, unitPrice: price },
    }
  }))

  const payload = {
    status: 'pending',
    billing: {
      first_name: customer.name,
      last_name: '',
      email: client.email || '',
      phone: customer.phone,
      address_1: address,
    },
    shipping: {
      first_name: customer.name,
      last_name: '',
      address_1: address,
    },
    customer_note: notes,
    line_items: resolvedItems.map((item) => item.wooLineItem),
    tax_lines: [],
  }
  const order = await wooRequest('orders', { method: 'POST', body: JSON.stringify(payload) })
  return { order, items: resolvedItems.map((item) => item.orderItem) }
}

const saveClientSession = (res, client) => {
  const user = toPublicClient(client)
  return res.json({ token: issueToken(client.id, 'client'), user: { ...user, role: 'client' } })
}

const toPublicOrder = (row) => ({
  id: row.id,
  wooOrderId: row.woo_order_id || null,
  clientId: row.client_id,
  clientName: row.client_name,
  phone: row.phone,
  email: row.email,
  status: row.status,
  total: Number(row.total),
  createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  confirmedAt: row.confirmed_at,
  invoiceNumber: row.invoice_number,
  address: row.address,
  notes: row.notes,
  items: JSON.parse(row.items),
})

const createNotification = async ({ audience, recipientId = null, message }) => {
  if (audience === 'clients') {
    const [clients] = await databasePool.query('SELECT id FROM clients')
    if (!clients.length) return []
    const notifications = clients.map((client) => [randomUUID(), 'client', client.id, message, new Date()])
    await databasePool.query(
      'INSERT INTO notifications (id, audience, recipient_id, message, created_at, is_read) VALUES ?',
      [notifications.map((notification) => [...notification, 0])],
    )
    return notifications.map(([id]) => id)
  }
  const id = randomUUID()
  await databasePool.execute(
    'INSERT INTO notifications (id, audience, recipient_id, message, created_at, is_read) VALUES (?, ?, ?, ?, ?, 0)',
    [id, audience, recipientId, message, new Date()],
  )
  return id
}

const registerClient = async (req, res) => {
  const name = String(req.body?.name || '').trim()
  const phone = normalizePhone(req.body?.phone || '')
  const password = String(req.body?.password || '')
  if (name.length < 2 || name.length > 120 || !isValidPhone(phone) || password.length < 8) {
    return res.status(400).json({ message: 'تحقق من الاسم ورقم الهاتف وكلمة المرور (8 أحرف على الأقل).' })
  }
  const client = {
    id: `CL-${randomUUID()}`,
    name,
    email: null,
    phone,
    passwordHash: await bcrypt.hash(password, 12),
    status: 'pending',
    tier: 'list',
    forcePasswordChange: false,
    rejectionReason: '',
    createdAt: new Date().toISOString().slice(0, 10),
  }
  try {
    await databasePool.execute(
      `INSERT INTO clients
        (id, name, email, phone, password_hash, status, tier, force_password_change, rejection_reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [client.id, client.name, client.email, client.phone, client.passwordHash, client.status, client.tier, 0, '', client.createdAt],
    )
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'رقم الهاتف مسجل بالفعل.' })
    throw error
  }
  await createNotification({
    audience: 'admin',
    message: `طلب تسجيل عميل جديد من ${client.name} (${client.phone})`,
  })
  return res.status(201).json({ ok: true })
}

const login = async (req, res) => {
  const identifier = String(req.body?.identifier || req.body?.email || '').trim()
  const password = String(req.body?.password || '')
  const configuredEmail = process.env.ADMIN_EMAIL.trim().toLowerCase()
  if (
    normalizePhone(identifier) === normalizePhone(process.env.ADMIN_PHONE) &&
    safeEqual(password, process.env.ADMIN_PASSWORD)
  ) {
    const token = issueToken(configuredEmail, 'admin')
    return res.json({
      token,
      user: { id: 'admin', email: configuredEmail, name: 'مدير النظام', role: 'admin' },
    })
  }

  const client = identifier.includes('@')
    ? await getClientByEmail(identifier.toLowerCase())
    : await getClientByPhone(identifier)
  if (!client || !await bcrypt.compare(password, client.passwordHash)) {
    return res.status(401).json({ message: 'رقم الهاتف أو البريد الإلكتروني أو كلمة المرور غير صحيحة.' })
  }
  const statusMessage = clientStatusMessage(client)
  if (statusMessage) return res.status(403).json({ message: statusMessage })
  return saveClientSession(res, client)
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }))

app.post('/api/auth/login', loginLimiter, login)
app.post('/api/auth/register', registrationLimiter, registerClient)
app.patch('/api/auth/password', authenticate, requireClient, async (req, res) => {
  const password = String(req.body?.password || '')
  if (password.length < 8) return res.status(400).json({ message: 'كلمة المرور يجب ألا تقل عن 8 أحرف.' })
  const [result] = await databasePool.execute(
    'UPDATE clients SET password_hash = ?, force_password_change = 0 WHERE id = ? AND status = ?',
    [await bcrypt.hash(password, 12), req.auth.id, 'active'],
  )
  if (!result.affectedRows) return res.status(404).json({ message: 'تعذر العثور على الحساب.' })
  const client = await getClientById(req.auth.id)
  return res.json({ user: { ...toPublicClient(client), role: 'client' } })
})

app.get('/api/auth/me', authenticate, async (req, res) => {
  if (req.auth.role === 'admin') {
    return res.json({ user: { id: 'admin', email: req.auth.id, name: 'مدير النظام', role: 'admin' } })
  }
  const client = await getClientById(req.auth.id)
  if (!client) return res.status(404).json({ message: 'تعذر العثور على الحساب.' })
  const statusMessage = clientStatusMessage(client)
  if (statusMessage) return res.status(403).json({ message: statusMessage })
  return res.json({ user: { ...toPublicClient(client), role: 'client' } })
})

app.post('/api/orders', authenticate, requireClient, orderLimiter, async (req, res) => {
  const name = String(req.body?.customer?.name || '').trim()
  const phone = String(req.body?.customer?.phone || '').trim()
  const address = String(req.body?.address || '').trim()
  const notes = String(req.body?.notes || '').trim()
  const items = req.body?.items
  if (name.length < 2 || name.length > 120 || phone.length < 8 || phone.length > 24 || address.length < 8 || address.length > 500 || notes.length > 1000) {
    return res.status(400).json({ message: 'تحقق من الاسم ورقم الهاتف وعنوان التوصيل.' })
  }
  if (!Array.isArray(items) || !items.length || items.length > 100) {
    return res.status(400).json({ message: 'السلة فارغة أو تحتوي على عدد منتجات غير صالح.' })
  }

  try {
    const client = await getClientById(req.auth.id)
    if (client?.status !== 'active') return res.status(403).json({ message: 'الحساب غير مفعل حالياً.' })
    const catalogProducts = new Map((await getCatalogProducts()).map((product) => [String(product.id), product]))
    const resolvedItems = items.map((item) => {
      const product = catalogProducts.get(String(item?.productId || '').trim())
      const quantity = Number(item?.quantity)
      const price = Number(product?.prices?.[client.tier])
      if (!product || !product.published || !product.available || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000 || !Number.isFinite(price) || price < 0) {
        const error = new Error('Invalid order item')
        error.status = 400
        error.code = 'invalid_order_item'
        throw error
      }
      return { productId: String(product.id), name: product.name, quantity, unitPrice: price }
    })
    const total = resolvedItems.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0)
    if (!Number.isFinite(total)) return res.status(400).json({ message: 'تعذر حساب إجمالي الطلب.' })

    let wooOrder = null
    let orderItems = resolvedItems
    if (wooConfigured()) {
      const created = await createWooOrder({ client, customer: { name, phone }, address, notes, items })
      wooOrder = created.order
      orderItems = created.items
    }

    const orderId = `ORD-${randomUUID()}`
    const createdAt = wooOrder?.date_created ? new Date(wooOrder.date_created) : new Date()
    const orderTotal = wooOrder ? Number(wooOrder.total) : total
    if (!Number.isFinite(orderTotal)) throw new Error('WooCommerce returned an invalid order total')
    await databasePool.execute(
      `INSERT INTO orders
        (id, woo_order_id, client_id, client_name, phone, email, status, total, created_at,
         confirmed_at, invoice_number, address, notes, items)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
      [
        orderId,
        wooOrder ? String(wooOrder.id) : null,
        client.id,
        name,
        phone,
        client.email,
        'pending',
        orderTotal,
        createdAt,
        address,
        notes,
        JSON.stringify(orderItems),
      ],
    )
    await createNotification({ audience: 'admin', message: `طلب جديد من ${name} (${orderId})` })
    const [orderRows] = await databasePool.execute('SELECT * FROM orders WHERE id = ?', [orderId])
    return res.status(201).json(toPublicOrder(orderRows[0]))
  } catch (error) {
    console.error('WooCommerce order creation failed:', { code: error.code || 'request_failed', status: error.status || 502 })
    if (error.code === 'invalid_order_item' || error.status === 400) {
      return res.status(400).json({ message: 'تعذر التحقق من المنتجات أو بيانات الطلب.' })
    }
    if (error.code === 'woocommerce_not_configured') {
      return res.status(503).json({ message: 'ربط WooCommerce غير مكتمل. تواصل مع الإدارة لإعداد المتجر.' })
    }
    if (error.code === 'woocommerce_invalid_url') {
      return res.status(503).json({ message: 'عنوان متجر WooCommerce يحتاج إلى إعداد صحيح وآمن.' })
    }
    if (error.code === 'woocommerce_product_not_found') {
      return res.status(422).json({ message: 'أحد المنتجات في السلة غير موجود في متجر WooCommerce. تواصل مع الإدارة.' })
    }
    if (error.status === 400 || error.status === 422) {
      return res.status(400).json({ message: 'تعذر التحقق من المنتجات أو بيانات الطلب.' })
    }
    return res.status(502).json({ message: 'تعذر إرسال الطلب إلى WooCommerce حالياً. لم يتم تأكيد الطلب.' })
  }
})

app.get('/api/orders', authenticate, requireClient, async (req, res) => {
  const [rows] = await databasePool.execute('SELECT * FROM orders WHERE client_id = ? ORDER BY created_at DESC', [req.auth.id])
  return res.json(rows.map(toPublicOrder))
})

app.get('/api/admin/orders', authenticate, requireAdmin, async (_req, res) => {
  const [rows] = await databasePool.query('SELECT * FROM orders ORDER BY created_at DESC')
  return res.json(rows.map(toPublicOrder))
})

app.patch('/api/admin/orders/:id', authenticate, requireAdmin, async (req, res) => {
  const status = req.body?.status
  if (!['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'].includes(status)) {
    return res.status(400).json({ message: 'حالة الطلب غير صحيحة.' })
  }
  const [rows] = await databasePool.execute('SELECT * FROM orders WHERE id = ? LIMIT 1', [req.params.id])
  const order = rows[0]
  if (!order) return res.status(404).json({ message: 'الطلب غير موجود.' })
  const confirmedAt = status === 'confirmed' ? (order.confirmed_at || new Date().toISOString().slice(0, 10)) : order.confirmed_at
  const invoiceNumber = status === 'confirmed' ? (order.invoice_number || `INV-${order.id}`) : order.invoice_number
  await databasePool.execute(
    'UPDATE orders SET status = ?, confirmed_at = ?, invoice_number = ? WHERE id = ?',
    [status, confirmedAt, invoiceNumber, req.params.id],
  )
  const [updatedRows] = await databasePool.execute('SELECT * FROM orders WHERE id = ?', [req.params.id])
  await databasePool.execute(
    `INSERT INTO audit_logs (id, actor, entity, field, old_value, new_value, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [randomUUID(), 'مدير النظام', order.id, 'حالة الطلب', order.status, status, new Date()],
  )
  if (order.status !== status) {
    const statusLabels = { pending: 'قيد المراجعة', confirmed: 'تم تأكيده', shipped: 'تم شحنه', delivered: 'تم تسليمه', cancelled: 'تم إلغاؤه' }
    await createNotification({
      audience: 'client',
      recipientId: order.client_id,
      message: `تم تحديث حالة طلبك ${order.id}: ${statusLabels[status]}.`,
    })
  }
  return res.json(toPublicOrder(updatedRows[0]))
})

app.get('/api/notifications', authenticate, async (req, res) => {
  let rows
  if (req.auth.role === 'admin') {
    ;[rows] = await databasePool.query("SELECT * FROM notifications WHERE audience = 'admin' ORDER BY created_at DESC")
  } else {
    ;[rows] = await databasePool.execute(
      "SELECT * FROM notifications WHERE audience = 'client' AND recipient_id = ? ORDER BY created_at DESC",
      [req.auth.id],
    )
  }
  return res.json(rows.map((row) => ({
    id: row.id,
    message: row.message,
    audience: row.audience,
    recipientId: row.recipient_id,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    read: Boolean(row.is_read),
  })))
})

app.post('/api/notifications', authenticate, async (req, res) => {
  const message = String(req.body?.message || '').trim()
  const audience = String(req.body?.audience || '')
  if (!message || message.length > 500) return res.status(400).json({ message: 'نص الإشعار مطلوب وبحد أقصى 500 حرف.' })
  if (req.auth.role === 'client' && audience !== 'admin') {
    return res.status(403).json({ message: 'لا يمكن للعميل إنشاء هذا النوع من الإشعارات.' })
  }
  if (req.auth.role === 'admin' && !['admin', 'client', 'clients'].includes(audience)) {
    return res.status(400).json({ message: 'جمهور الإشعار غير صحيح.' })
  }
  const recipientId = req.auth.role === 'client' ? null : String(req.body?.recipientId || '').trim() || null
  if (audience === 'client' && !recipientId) return res.status(400).json({ message: 'حدد العميل المستهدف بالإشعار.' })
  const id = await createNotification({ audience, recipientId, message })
  return res.status(201).json({ id })
})

app.patch('/api/notifications/read', authenticate, async (req, res) => {
  if (req.auth.role === 'admin') {
    await databasePool.execute("UPDATE notifications SET is_read = 1 WHERE audience = 'admin'")
  } else {
    await databasePool.execute(
      "UPDATE notifications SET is_read = 1 WHERE audience = 'client' AND recipient_id = ?",
      [req.auth.id],
    )
  }
  return res.json({ ok: true })
})

app.get('/api/admin/audit', authenticate, requireAdmin, async (_req, res) => {
  const [rows] = await databasePool.query('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 1000')
  return res.json(rows.map((row) => ({
    id: row.id,
    actor: row.actor,
    entity: row.entity,
    field: row.field,
    oldValue: row.old_value,
    newValue: row.new_value,
    date: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  })))
})

app.post('/api/admin/audit', authenticate, requireAdmin, async (req, res) => {
  const entry = req.body || {}
  const fields = ['entity', 'field', 'oldValue', 'newValue']
  if (fields.some((field) => typeof entry[field] !== 'string' || entry[field].length > 1000)) {
    return res.status(400).json({ message: 'بيانات سجل التعديلات غير صالحة.' })
  }
  const actor = String(entry.actor || 'مدير النظام').slice(0, 120)
  const id = randomUUID()
  await databasePool.execute(
    `INSERT INTO audit_logs (id, actor, entity, field, old_value, new_value, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, actor, entry.entity, entry.field, entry.oldValue, entry.newValue, new Date()],
  )
  return res.status(201).json({ id })
})

app.get('/api/admin/clients', authenticate, requireAdmin, async (_req, res) => {
  const [clients] = await databasePool.query('SELECT * FROM clients ORDER BY created_at DESC')
  return res.json(clients.map((row) => toPublicClient({
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    status: row.status,
    tier: row.tier,
    forcePasswordChange: row.force_password_change,
    rejectionReason: row.rejection_reason,
    createdAt: row.created_at,
  })))
})

app.patch('/api/admin/clients/:id', authenticate, requireAdmin, async (req, res) => {
  const updates = {}
  if (req.body?.status !== undefined) {
    if (!['pending', 'active', 'suspended', 'rejected'].includes(req.body.status)) {
      return res.status(400).json({ message: 'حالة الحساب غير صحيحة.' })
    }
    updates.status = req.body.status
  }
  if (req.body?.tier !== undefined) {
    if (!tiers.includes(req.body.tier)) return res.status(400).json({ message: 'الشريحة السعرية غير صحيحة.' })
    updates.tier = req.body.tier
  }
  if (req.body?.rejectionReason !== undefined) {
    updates.rejectionReason = String(req.body.rejectionReason).trim().slice(0, 500)
  }
  if (!Object.keys(updates).length) return res.status(400).json({ message: 'لا توجد تغييرات صالحة للحفظ.' })
  const columnNames = { status: 'status', tier: 'tier', rejectionReason: 'rejection_reason' }
  const assignments = Object.keys(updates).map((field) => `${columnNames[field]} = ?`)
  const values = [...Object.entries(updates).map(([field, value]) => field === 'rejectionReason' ? String(value).trim().slice(0, 500) : value), req.params.id]
  const existingClient = await getClientById(req.params.id)
  if (!existingClient) return res.status(404).json({ message: 'العميل غير موجود.' })
  await databasePool.execute(
    `UPDATE clients SET ${assignments.join(', ')} WHERE id = ?`,
    values,
  )
  const client = await getClientById(req.params.id)
  const response = toPublicClient(client)
  if (existingClient.status === 'pending' && updates.status === 'active') {
    await createNotification({
      audience: 'client',
      recipientId: client.id,
      message: 'تم قبول طلبك. يمكنك الآن تسجيل الدخول إلى بوابة HM للأعمال.',
    })
    response.notificationDelivery = await sendApprovalMessages(client)
  }
  return res.json(response)
})

app.post('/api/admin/woocommerce/sync-products', authenticate, requireAdmin, async (_req, res) => {
  try {
    return res.json(await syncWooCommerceProducts())
  } catch (error) {
    return res.status(error.status || 502).json({
      message: error.message || 'تعذرت مزامنة المنتجات من WooCommerce. لم يتم تغيير الكتالوج.',
    })
  }
})

app.get('/api/products', authenticate, async (req, res) => {
  const products = await getCatalogProducts()
  res.set('Cache-Control', 'no-store')
  if (req.auth.role === 'admin') return res.json(products)
  const tier = req.auth.tier
  return res.json(products.map((product) => ({
    ...product,
    prices: { [tier]: product.prices?.[tier] ?? product.prices?.list ?? 0 },
  })))
})

app.get('/api/products/popularity', authenticate, requireClient, async (_req, res) => {
  const [orders] = await databasePool.query("SELECT items FROM orders WHERE status != 'cancelled'")
  const quantitiesByProduct = new Map()
  for (const order of orders) {
    const items = JSON.parse(order.items)
    if (!Array.isArray(items)) throw new Error('Stored order items are invalid')
    for (const item of items) {
      const productId = String(item.productId || '').trim()
      const quantity = Number(item.quantity)
      if (productId && Number.isFinite(quantity) && quantity > 0) {
        quantitiesByProduct.set(productId, (quantitiesByProduct.get(productId) || 0) + quantity)
      }
    }
  }
  const rankedProductIds = [...quantitiesByProduct]
    .sort((left, right) => right[1] - left[1])
    .map(([productId]) => productId)
  res.set('Cache-Control', 'no-store')
  return res.json(rankedProductIds)
})

app.post('/api/chat', authenticate, requireClient, chatLimiter, async (req, res) => {
  const rawMessages = req.body?.messages
  if (!Array.isArray(rawMessages) || rawMessages.length < 1 || rawMessages.length > 16) {
    return res.status(400).json({ message: 'صيغة المحادثة غير صالحة.' })
  }

  const messages = []
  let totalCharacters = 0
  for (const message of rawMessages) {
    if (!message || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string') {
      return res.status(400).json({ message: 'صيغة إحدى رسائل المحادثة غير صالحة.' })
    }
    const content = message.content.trim()
    if (!content || content.length > 2000) {
      return res.status(400).json({ message: 'يجب أن تكون الرسالة بين حرف واحد و2000 حرف.' })
    }
    totalCharacters += content.length
    messages.push({ role: message.role, content })
  }
  if (totalCharacters > 12_000 || messages[messages.length - 1].role !== 'user') {
    return res.status(400).json({ message: 'حجم المحادثة كبير جداً أو لا تنتهي برسالة عميل.' })
  }

  let aiConfig
  try {
    aiConfig = getAIConfig()
  } catch (error) {
    return res.status(error.status || 503).json({ message: error.message })
  }

  let chatbotProducts
  try {
    chatbotProducts = await getChatbotProducts(req.auth.tier)
  } catch (error) {
    console.error('AI chat could not load the current product catalog:', error.message)
    return res.status(500).json({ message: 'تعذر تحميل كتالوج المنتجات للمساعد. حاول مرة أخرى.' })
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 60_000)
  timeoutId.unref()
  res.on('close', () => {
    if (!res.writableEnded) controller.abort()
  })

  let upstream
  try {
    const endpoint = aiConfig.provider === 'gemini'
      ? new URL(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(aiConfig.model)}:streamGenerateContent?alt=sse`)
      : new URL('https://api.openai.com/v1/chat/completions')
    const requestBody = aiConfig.provider === 'gemini'
      ? {
        systemInstruction: { parts: [{ text: createSystemPrompt(chatbotProducts, messages) }] },
        contents: messages.map((message) => ({
          role: message.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: message.content }],
        })),
        generationConfig: { maxOutputTokens: 1200, temperature: 0.4 },
      }
      : {
        model: aiConfig.model,
        stream: true,
        messages: [
          { role: 'system', content: createSystemPrompt(chatbotProducts, messages) },
          ...messages,
        ],
        max_tokens: 1200,
        temperature: 0.4,
      }
    upstream = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(aiConfig.provider === 'gemini'
          ? { 'x-goog-api-key': aiConfig.apiKey }
          : { Authorization: `Bearer ${aiConfig.apiKey}` }),
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    })
  } catch (error) {
    clearTimeout(timeoutId)
    if (controller.signal.aborted && res.destroyed) return
    console.error('AI chat request failed:', { provider: aiConfig.provider, error: error.name || 'request_failed' })
    return res.status(502).json({ message: 'تعذر الاتصال بخدمة المحادثة الآن. حاول مرة أخرى.' })
  }

  if (!upstream.ok || !upstream.body) {
    clearTimeout(timeoutId)
    console.error('AI chat provider returned an error:', { provider: aiConfig.provider, status: upstream.status })
    return res.status(502).json({ message: 'تعذر الحصول على رد من خدمة المحادثة. حاول مرة أخرى.' })
  }

  res.status(200)
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders()

  const sendEvent = (payload) => {
    if (!res.destroyed) res.write(`data: ${JSON.stringify(payload)}\n\n`)
  }
  const reader = upstream.body.getReader()
  const decoder = new TextDecoder()
  const assistantTextSanitizer = createAssistantTextSanitizer()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (!data || data === '[DONE]') continue
        try {
          const event = JSON.parse(data)
          const text = aiConfig.provider === 'gemini'
            ? event.candidates?.[0]?.content?.parts
              ?.filter((part) => typeof part.text === 'string' && !part.thought)
              .map((part) => part.text)
              .join('')
            : event.choices?.[0]?.delta?.content
          if (text) {
            const sanitizedText = assistantTextSanitizer.push(text)
            if (sanitizedText) sendEvent({ text: sanitizedText })
          }
        } catch (error) {
          console.error('Unable to parse an AI chat stream event:', error.name || 'invalid_event')
        }
      }
    }
    const finalLine = buffer.trim()
    if (finalLine.startsWith('data:')) {
      const event = JSON.parse(finalLine.slice(5).trim())
      const text = aiConfig.provider === 'gemini'
        ? event.candidates?.[0]?.content?.parts
          ?.filter((part) => typeof part.text === 'string' && !part.thought)
          .map((part) => part.text)
          .join('')
        : event.choices?.[0]?.delta?.content
      if (text) {
        const sanitizedText = assistantTextSanitizer.push(text)
        if (sanitizedText) sendEvent({ text: sanitizedText })
      }
    }
    const remainingText = assistantTextSanitizer.flush()
    if (remainingText) sendEvent({ text: remainingText })
    sendEvent({ done: true })
    res.end()
  } catch (error) {
    if (!controller.signal.aborted) {
      console.error('AI chat stream failed:', { provider: aiConfig.provider, error: error.name || 'stream_failed' })
      sendEvent({ error: 'انقطع الاتصال أثناء إنشاء الرد. حاول مرة أخرى.' })
      res.end()
    }
  } finally {
    clearTimeout(timeoutId)
    reader.releaseLock()
  }
})

app.patch('/api/products/:id/images', authenticate, requireAdmin, async (req, res) => {
  const images = req.body?.images
  if (!Array.isArray(images) || images.length > 10 || images.some((image) => {
    if (typeof image !== 'string' || Buffer.byteLength(image, 'utf8') > 8 * 1024 * 1024) return true
    return !/^https?:\/\/\S+$/i.test(image) && !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/i.test(image)
  })) {
    return res.status(400).json({ message: 'قائمة الصور غير صالحة أو يتجاوز حجم إحداها الحد المسموح.' })
  }

  const [rows] = await databasePool.execute('SELECT product_data FROM products WHERE id = ? LIMIT 1', [req.params.id])
  if (!rows.length) return res.status(404).json({ message: 'المنتج غير موجود.' })

  const product = JSON.parse(rows[0].product_data)
  product.images = images
  await databasePool.execute('UPDATE products SET product_data = ? WHERE id = ?', [JSON.stringify(product), req.params.id])
  return res.json({ id: req.params.id, images })
})

app.post('/api/admin/products/restore-images', authenticate, requireAdmin, async (_req, res) => {
  try {
    return res.json(await restoreShopifyProductImages())
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.message || 'تعذر استعادة صور المنتجات حالياً.',
    })
  }
})

app.get('/api/categories', authenticate, async (_req, res) => {
  const categories = await getCategories()
  res.set('Cache-Control', 'no-store')
  return res.json(categories)
})

app.put('/api/categories', authenticate, requireAdmin, async (req, res) => {
  const rawCategories = req.body?.categories
  if (!Array.isArray(rawCategories) || rawCategories.length > 200 || rawCategories.some((category) => typeof category !== 'string' || !category.trim())) {
    return res.status(400).json({ message: 'قائمة التصنيفات غير صالحة.' })
  }
  const categories = [...new Set(rawCategories.map((category) => category.trim()))]
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    await replaceCategories(connection, categories)
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
  return res.json(categories)
})

app.put('/api/products/replace', authenticate, requireAdmin, async (req, res) => {
  const validationMessage = validateCatalog(req.body || {})
  if (validationMessage) return res.status(400).json({ message: validationMessage })

  const serializedSize = Buffer.byteLength(JSON.stringify(req.body), 'utf8')
  if (serializedSize > 10 * 1024 * 1024) {
    return res.status(413).json({ message: 'حجم بيانات الكتالوج يتجاوز الحد المسموح (10 ميجابايت).' })
  }

  const categories = [...new Set(req.body.categories.map((category) => category.trim()))]
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    await connection.query('DELETE FROM products')
    await replaceCategories(connection, categories)
    await insertProducts(connection, req.body.products)
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
  return res.json({ count: req.body.products.length, updatedAt: new Date().toISOString() })
})

app.use((error, _req, res, _next) => {
  if (error.type === 'entity.too.large') {
    return res.status(413).json({ message: 'حجم الطلب أكبر من الحد المسموح.' })
  }
  if (error instanceof SyntaxError && 'body' in error) {
    return res.status(400).json({ message: 'بيانات الطلب بصيغة غير صحيحة.' })
  }
  if (error.status === 403) {
    return res.status(403).json({ message: 'الموقع الحالي غير مسموح له بالاتصال بالخادم.' })
  }
  console.error(error)
  return res.status(500).json({ message: 'حدث خطأ في الخادم. حاول مرة أخرى.' })
})

const start = async () => {
  await databasePool.query(`
    CREATE TABLE IF NOT EXISTS clients (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      email VARCHAR(254) NULL UNIQUE,
      phone VARCHAR(24) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      status ENUM('pending', 'active', 'suspended', 'rejected') NOT NULL DEFAULT 'pending',
      tier ENUM('pharmacies', 'wholesale', 'retail', 'list', 'companies') NOT NULL DEFAULT 'list',
      force_password_change TINYINT(1) NOT NULL DEFAULT 0,
      rejection_reason VARCHAR(500) NOT NULL DEFAULT '',
      created_at DATE NOT NULL,
      UNIQUE KEY uq_clients_phone (phone),
      KEY idx_clients_status_created (status, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `)
  await databasePool.query('ALTER TABLE clients MODIFY email VARCHAR(254) NULL')
  const [phoneIndexes] = await databasePool.query("SHOW INDEX FROM clients WHERE Key_name = 'uq_clients_phone'")
  if (!phoneIndexes.length) {
    await databasePool.query('ALTER TABLE clients ADD UNIQUE KEY uq_clients_phone (phone)')
  }
  await databasePool.query(`
    CREATE TABLE IF NOT EXISTS categories (
      name VARCHAR(191) NOT NULL PRIMARY KEY
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `)
  await databasePool.query(`
    CREATE TABLE IF NOT EXISTS products (
      id VARCHAR(100) NOT NULL PRIMARY KEY,
      sku VARCHAR(191) NOT NULL UNIQUE,
      name VARCHAR(255) NOT NULL,
      category VARCHAR(191) NOT NULL DEFAULT '',
      stock DECIMAL(12,3) NOT NULL DEFAULT 0,
      stock_unlimited TINYINT(1) NOT NULL DEFAULT 0,
      consumer_price DECIMAL(14,2) NOT NULL DEFAULT 0,
      price_pharmacies DECIMAL(14,2) NOT NULL DEFAULT 0,
      price_wholesale DECIMAL(14,2) NOT NULL DEFAULT 0,
      price_retail DECIMAL(14,2) NOT NULL DEFAULT 0,
      price_list DECIMAL(14,2) NOT NULL DEFAULT 0,
      price_companies DECIMAL(14,2) NOT NULL DEFAULT 0,
      published TINYINT(1) NOT NULL DEFAULT 1,
      available TINYINT(1) NOT NULL DEFAULT 1,
      product_data LONGTEXT NOT NULL,
      KEY idx_products_category (category),
      KEY idx_products_published_available (published, available)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `)
  await databasePool.query(`
    CREATE TABLE IF NOT EXISTS orders (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      woo_order_id VARCHAR(64) NULL UNIQUE,
      client_id VARCHAR(64) NOT NULL,
      client_name VARCHAR(120) NOT NULL,
      phone VARCHAR(24) NOT NULL,
      email VARCHAR(254) NULL,
      status ENUM('pending', 'confirmed', 'shipped', 'delivered', 'cancelled') NOT NULL DEFAULT 'pending',
      total DECIMAL(14,2) NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL,
      confirmed_at DATE NULL,
      invoice_number VARCHAR(100) NULL,
      address VARCHAR(500) NOT NULL,
      notes VARCHAR(1000) NOT NULL DEFAULT '',
      items LONGTEXT NOT NULL,
      KEY idx_orders_client_created (client_id, created_at),
      KEY idx_orders_status_created (status, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `)
  await databasePool.query(`
    CREATE TABLE IF NOT EXISTS notifications (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      audience ENUM('admin', 'client', 'clients') NOT NULL,
      recipient_id VARCHAR(64) NULL,
      message VARCHAR(500) NOT NULL,
      created_at DATETIME NOT NULL,
      is_read TINYINT(1) NOT NULL DEFAULT 0,
      KEY idx_notifications_audience_created (audience, created_at),
      KEY idx_notifications_recipient_created (recipient_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `)
  await databasePool.query(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      actor VARCHAR(120) NOT NULL,
      entity VARCHAR(191) NOT NULL,
      field VARCHAR(191) NOT NULL,
      old_value TEXT NOT NULL,
      new_value TEXT NOT NULL,
      created_at DATETIME NOT NULL,
      KEY idx_audit_created (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `)
  const [[{ productCount }]] = await databasePool.query('SELECT COUNT(*) AS productCount FROM products')
  console.info(`Loaded MySQL catalog with ${productCount} products; automatic catalog seeding is disabled`)
  console.info('The AI chat assistant will search the live MySQL catalog for each customer message')
  app.listen(port, () => console.info(`HM products API listening on port ${port}`))
}

start().catch(async (error) => {
  console.error('Failed to start the products API:', error)
  await databasePool.end()
  process.exitCode = 1
})
