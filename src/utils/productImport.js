import { CATEGORIES } from '../constants/categories.js'
import { TIERS } from '../constants/tiers.js'

const isLegacyImageUrl = (image) => /^https?:\/\/(?:www\.)?hawaacosmetics\.com\/wp-content\/uploads\//i.test(image)

export const tierHeaders = Object.fromEntries(TIERS.map((tier) => [tier.id, `سعر البيع - ${tier.label}`]))
export const productImportHeaders = [
  'المعرف',
  'رمز المنتج SKU',
  'الاسم',
  'وصف قصير',
  'الوصف',
  'تم النشر',
  'هل هي مميزة',
  'عرض مميز',
  'إبراز الأكثر رواجاً',
  'متوفر',
  'المخزون',
  'التصنيفات',
  'العلامات التجارية',
  'الصور',
  ...TIERS.map((tier) => tierHeaders[tier.id]),
  'السعر الافتراضي',
]

export const parseProductImport = async (input) => {
  const XLSX = await import('xlsx')
  let workbook
  if (typeof input === 'string') {
    workbook = XLSX.read(input, { type: 'string' })
  } else {
    const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input
    const isZipWorkbook = bytes[0] === 0x50 && bytes[1] === 0x4b
    const isLegacyWorkbook = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0
    if (isZipWorkbook || isLegacyWorkbook) {
      workbook = XLSX.read(bytes, { type: 'array' })
    } else {
      const encoding = bytes[0] === 0xff && bytes[1] === 0xfe
        ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? 'utf-16be'
          : 'utf-8'
      workbook = XLSX.read(new TextDecoder(encoding).decode(bytes), { type: 'string' })
    }
  }
  if (!workbook.SheetNames.length) return { products: [], categories: [], errors: ['الملف لا يحتوي على ورقة بيانات.'] }
  const data = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { defval: '' })
  if (!data.length) return { products: [], categories: [], errors: ['الملف لا يحتوي على صفوف بيانات.'] }
  if (data.length > 5000) return { products: [], categories: [], errors: ['الحد الأقصى للاستيراد هو 5000 صف في الملف الواحد.'] }

  const firstRow = data[0]
  const isShopifyExport = ['Handle', 'Title', 'Status', 'SKU', 'Price EGP', 'Compare At Price EGP']
    .every((header) => Object.hasOwn(firstRow, header))
  const fields = [
    { name: 'رمز المنتج SKU', headers: isShopifyExport ? ['SKU'] : ['رمز المنتج SKU', 'رمز المنتج (SKU)'] },
    { name: 'الاسم', headers: isShopifyExport ? ['Title'] : ['الاسم'] },
    ...(!isShopifyExport ? [
      { name: 'تم النشر', headers: ['تم النشر'] },
      { name: 'السعر الافتراضي', headers: ['السعر الافتراضي'] },
    ] : []),
  ]
  const hasTierPrices = TIERS.every((tier) => Object.hasOwn(firstRow, tierHeaders[tier.id]))
  const hasSalePrice = Object.hasOwn(firstRow, 'سعر التخفيض') || isShopifyExport
  const missing = fields
    .filter((field) => !field.headers.some((header) => Object.hasOwn(firstRow, header)))
    .map((field) => field.name)
  if (!hasTierPrices && !hasSalePrice) missing.push('سعر التخفيض أو أعمدة أسعار الشرائح الخمس')
  if (missing.length) {
    return { products: [], categories: [], errors: [`أعمدة مطلوبة غير موجودة: ${missing.join('، ')}`] }
  }

  const value = (row, ...headers) => {
    for (const header of headers) {
      if (Object.hasOwn(row, header)) return row[header]
    }
    return ''
  }
  const asText = (inputValue) => String(inputValue ?? '').trim()
  const asBoolean = (inputValue, defaultValue = true) => {
    const normalized = asText(inputValue).toLowerCase()
    if (!normalized) return defaultValue
    return !['0', 'false', 'no', 'لا', 'غير متوفر', 'hidden', 'draft'].includes(normalized)
  }
  const errors = []
  const seenSkus = new Set()
  const seenIds = new Set()
  const products = data.map((row, index) => {
    const name = asText(value(row, isShopifyExport ? 'Title' : 'الاسم'))
    const sku = asText(value(row, isShopifyExport ? 'SKU' : 'رمز المنتج SKU', 'رمز المنتج (SKU)'))
    const stockValue = isShopifyExport ? value(row, 'Inventory Quantity') : value(row, 'المخزون')
    const parsedStock = stockValue === '' || stockValue == null ? null : Number(stockValue)
    const stock = parsedStock !== null && parsedStock < 0 ? null : parsedStock
    const salePrice = Number(value(row, isShopifyExport ? 'Price EGP' : 'سعر التخفيض'))
    const consumer = Number(value(row, isShopifyExport ? 'Compare At Price EGP' : 'السعر الافتراضي'))
    const handle = isShopifyExport ? asText(value(row, 'Handle')).replace(/^wc-/i, '') : ''
    const id = asText(value(row, 'المعرف', 'هو المعرف') || handle || `IMP-${Date.now()}-${index}`)
    const prices = Object.fromEntries(TIERS.map((tier) => [
      tier.id,
      isShopifyExport ? salePrice : (hasTierPrices ? Number(value(row, tierHeaders[tier.id])) : salePrice),
    ]))

    if (!name) errors.push(`الصف ${index + 2}: الاسم مطلوب`)
    if (!sku) errors.push(`الصف ${index + 2}: رمز SKU مطلوب`)
    if (sku && seenSkus.has(sku.toLowerCase())) errors.push(`الصف ${index + 2}: رمز SKU مكرر (${sku})`)
    if (sku) seenSkus.add(sku.toLowerCase())
    if (seenIds.has(id)) errors.push(`الصف ${index + 2}: معرف المنتج مكرر (${id})`)
    seenIds.add(id)
    if (parsedStock !== null && (!Number.isFinite(parsedStock) || (!isShopifyExport && parsedStock < 0))) {
      errors.push(`الصف ${index + 2}: المخزون يجب أن يكون رقماً غير سالب`)
    }
    for (const tier of TIERS) {
      if (!Number.isFinite(prices[tier.id]) || prices[tier.id] < 0) {
        errors.push(`الصف ${index + 2}: ${isShopifyExport ? 'Price EGP' : (hasTierPrices ? tierHeaders[tier.id] : 'سعر التخفيض')} غير صحيح`)
      }
    }
    if (!Number.isFinite(consumer) || consumer < 0) errors.push(`الصف ${index + 2}: السعر الافتراضي غير صحيح`)
    if (isShopifyExport && (!Number.isFinite(Number(value(row, 'Compare At Price EGP'))) ||
        Number(value(row, 'Compare At Price EGP')) < 0)) {
      errors.push(`الصف ${index + 2}: Compare At Price EGP غير صحيح`)
    }

    const categoryValues = asText(value(row, isShopifyExport ? 'Product Type' : 'التصنيفات'))
      .split(',')
      .map((category) => category.trim())
      .filter(Boolean)
    const categories = categoryValues.length ? categoryValues : [CATEGORIES[0]]
    const status = asText(value(row, 'Status')).toUpperCase()
    if (isShopifyExport && !['ACTIVE', 'DRAFT'].includes(status)) {
      errors.push(`الصف ${index + 2}: حالة المنتج غير مدعومة (${status || 'فارغة'})`)
    }
    const published = isShopifyExport ? status === 'ACTIVE' : asBoolean(value(row, 'تم النشر'), false)
    const available = isShopifyExport ? status === 'ACTIVE' : asBoolean(value(row, 'متوفر', 'متوفر؟'), true)
    const images = asText(value(row, 'الصور'))
      .split(',')
      .map((image) => image.trim())
      .filter((image) => image && !isLegacyImageUrl(image))
    return {
      id,
      sku,
      name,
      shortDescription: isShopifyExport ? '' : asText(value(row, 'وصف قصير')),
      description: isShopifyExport ? '' : asText(value(row, 'الوصف')),
      published,
      featured: isShopifyExport ? false : asBoolean(value(row, 'هل هي مميزة', 'هل هي مميزة؟'), false),
      showInOffers: asBoolean(value(row, 'عرض مميز'), false),
      promotePopular: asBoolean(value(row, 'إبراز الأكثر رواجاً'), false),
      available,
      stock: stock !== null && Number.isFinite(stock) ? stock : null,
      category: categories[0],
      categories,
      brand: isShopifyExport ? '' : asText(value(row, 'العلامات التجارية')),
      vendor: isShopifyExport ? asText(value(row, 'Vendor')) : '',
      handle: isShopifyExport ? asText(value(row, 'Handle')) : '',
      tags: isShopifyExport ? asText(value(row, 'Tags')).split(',').map((tag) => tag.trim()).filter(Boolean) : [],
      variant: isShopifyExport ? asText(value(row, 'Variant')) : '',
      images,
      prices: Object.fromEntries(TIERS.map((tier) => [
        tier.id,
        Number.isFinite(prices[tier.id]) ? prices[tier.id] : 0,
      ])),
      consumerPrice: Number.isFinite(consumer) ? consumer : 0,
      unit: 'قطعة',
    }
  })

  return {
    products,
    categories: [...new Set(products.flatMap((product) => product.categories))],
    errors,
  }
}
