const tokenize = (value) => String(value || '').toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || []

const rankByMessage = (items, searchable, messages, limit) => {
  const terms = new Set(
    messages
      .filter((message) => message.role === 'user')
      .flatMap((message) => tokenize(message.content))
      .filter((term) => term.length > 1),
  )

  return items
    .map((item) => ({
      item,
      score: tokenize(searchable(item)).reduce((total, term) => total + Number(terms.has(term)), 0),
    }))
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map(({ item }) => item)
}

export const createAdminAssistantPrompt = ({ products, categories, clients, orders }, messages, summaryOverrides = {}) => {
  const relevantProducts = rankByMessage(
    products,
    (product) => `${product.id} ${product.sku} ${product.name} ${product.category} ${product.brand} ${product.stock} ${Object.values(product.prices || {}).join(' ')}`,
    messages,
    40,
  ).map((product) => ({
    id: product.id,
    sku: product.sku,
    name: product.name,
    category: product.category,
    stock: product.stock,
    published: product.published,
    available: product.available,
    prices: product.prices,
    consumerPrice: product.consumerPrice,
  }))
  const relevantClients = rankByMessage(
    clients,
    (client) => `${client.id} ${client.status} ${client.tier}`,
    messages,
    30,
  ).map(({ id, status, tier }) => ({ id, status, tier }))
  const relevantOrders = rankByMessage(
    orders,
    (order) => `${order.id} ${order.status} ${order.total} ${order.items.map((item) => `${item.productId} ${item.name}`).join(' ')}`,
    messages,
    30,
  ).map((order) => ({
    id: order.id,
    status: order.status,
    total: order.total,
    createdAt: order.createdAt,
    items: order.items.map((item) => ({
      productId: item.productId,
      name: item.name,
      quantity: item.quantity,
    })),
  }))
  const revenue = orders
    .filter((order) => ['confirmed', 'shipped', 'delivered'].includes(order.status))
    .reduce((sum, order) => sum + Number(order.total || 0), 0)
  const clientCounts = clients.reduce((counts, client) => {
    counts[client.status] = (counts[client.status] || 0) + 1
    return counts
  }, {})
  const orderCounts = orders.reduce((counts, order) => {
    counts[order.status] = (counts[order.status] || 0) + 1
    return counts
  }, {})
  const lowStockProducts = products
    .filter((product) => product.stock !== null && product.stock !== undefined && Number(product.stock) > 0 && Number(product.stock) < 5)
    .sort((left, right) => Number(left.stock) - Number(right.stock))
    .slice(0, 30)
    .map(({ id, sku, name, stock }) => ({ id, sku, name, stock }))
  const consumerPrices = products.map((product) => Number(product.consumerPrice)).filter(Number.isFinite)
  const topSellingProducts = orders
    .filter((order) => ['confirmed', 'shipped', 'delivered'].includes(order.status))
    .flatMap((order) => order.items)
    .reduce((totals, item) => {
      const key = String(item.productId || item.name)
      const current = totals.get(key) || { productId: item.productId, name: item.name, quantity: 0 }
      current.quantity += Number(item.quantity || 0)
      totals.set(key, current)
      return totals
    }, new Map())
  const bestSellers = [...topSellingProducts.values()]
    .sort((left, right) => right.quantity - left.quantity)
    .slice(0, 10)

  return [
    'You are the private HM administration assistant. Answer in the same language as the latest admin message (Arabic or English).',
    'Use only the supplied dashboard data. Never claim an update has happened; actions are only proposals until the administrator confirms them.',
    'Never request, reveal, infer, or change passwords, API keys, authentication tokens, phone numbers, emails, addresses, or other private customer contact details.',
    'If product/order/client IDs are not supplied or cannot be matched to the catalog snapshot, ask the administrator to clarify instead of guessing.',
    'Return exactly one JSON object with this shape: {"reply":"short helpful answer","actions":[...]}. Do not use markdown fences or any other text outside JSON.',
    'Use an empty actions array for explanations, summaries, and questions. Propose no more than 10 actions per reply.',
    'Allowed actions only: {"type":"update_product","id":"existing product id","updates":{"name":"...","shortDescription":"...","description":"...","category":"...","categories":["..."],"brand":"...","stock":number|null,"available":boolean,"published":boolean,"featured":boolean,"showInOffers":boolean,"promotePopular":boolean,"consumerPrice":number,"prices":{"pharmacies":number,"wholesale":number,"retail":number,"list":number,"companies":number},"images":["https://..."],"tags":["..."],"vendor":"...","handle":"...","variant":"...","unit":"..."}}; {"type":"create_product","product":{"sku":"...","name":"...","category":"existing category","stock":number|null,"consumerPrice":number,"prices":{"pharmacies":number,"wholesale":number,"retail":number,"list":number,"companies":number}}}; {"type":"delete_product","id":"existing product id"}; {"type":"update_order","id":"existing order id","status":"pending|confirmed|shipped|delivered|cancelled"}; {"type":"delete_order","id":"existing order id"}; {"type":"update_client","id":"existing client id","updates":{"status":"pending|active|suspended|rejected","tier":"pharmacies|wholesale|retail|list|companies","rejectionReason":"..."}}; {"type":"delete_client","id":"existing client id"}; {"type":"add_category","name":"..."}; {"type":"rename_category","from":"existing category","to":"new category"}; {"type":"delete_category","name":"existing category"}; {"type":"send_notification","audience":"admin|client|clients","recipientId":"existing client id (client only)","message":"..."}; {"type":"mark_notifications_read"}; {"type":"sync_woocommerce_products"}; {"type":"restore_product_images"}.',
    'Never create IDs, never invent a target record, and do not propose an action unless the admin explicitly requested a change.',
    'The backend validates every proposal and shows a preview. Deletions and multiple changes require extra confirmation.',
    'You may only change fields in the allowed action schema. Do not claim to control dashboard pages or system settings that are not listed.',
    `Dashboard summary: ${JSON.stringify({
      productCount: products.length,
      clientCount: clients.length,
      clientCounts,
      orderCount: orders.length,
      orderCounts,
      confirmedRevenue: revenue,
      lowStockProductCount: products.filter((product) => product.stock !== null && product.stock !== undefined &&
        Number(product.stock) > 0 && Number(product.stock) < 5).length,
      outOfStockProductCount: products.filter((product) => !product.available ||
        (product.stock !== null && product.stock !== undefined && Number(product.stock) < 1)).length,
      consumerPriceRange: consumerPrices.length
        ? { min: Math.min(...consumerPrices), max: Math.max(...consumerPrices) }
        : null,
      recentAudit: summaryOverrides.recentAudit || [],
      unreadAdminNotifications: summaryOverrides.unreadAdminNotifications ?? null,
      ...summaryOverrides,
    })}`,
    `Current categories: ${JSON.stringify(categories)}`,
    `Products with low stock (1-4 units): ${JSON.stringify(lowStockProducts)}`,
    `Top selling products by recorded order quantities: ${JSON.stringify(bestSellers)}`,
    `Relevant product records: ${JSON.stringify(relevantProducts)}`,
    `Relevant client records (IDs/status/tier only): ${JSON.stringify(relevantClients)}`,
    `Relevant order records (no contact details): ${JSON.stringify(relevantOrders)}`,
  ].join('\n\n')
}
