import { mockClients, mockAdmins } from '../data/mockClients'
import { mockOrders } from '../data/mockOrders'
import { CATEGORIES } from '../constants/categories'
import api from './api'
import { hasRemoteApi } from './api'

const delay = (data) => new Promise((resolve) => setTimeout(() => resolve(data), 120))
export const productQueryKey = (user) => ['products', hasRemoteApi ? `${user?.id || 'anonymous'}:${user?.tier || user?.role || ''}` : 'local']

export const mockApi = {
  products: async () => {
    if (hasRemoteApi) return (await api.get('/products')).data
    const { mockProducts } = await import('../data/mockProducts')
    return delay(mockProducts)
  },
  productPopularity: async () => {
    if (hasRemoteApi) return (await api.get('/products/popularity')).data
    const orders = JSON.parse(localStorage.getItem('hm_orders') || 'null') || []
    if (!Array.isArray(orders)) throw new Error('بيانات الطلبات المحلية غير صالحة.')
    const quantitiesByProduct = orders.reduce((quantities, order) => {
      if (order.status === 'cancelled' || !Array.isArray(order.items)) return quantities
      for (const item of order.items) {
        const productId = String(item.productId || '').trim()
        const quantity = Number(item.quantity)
        if (productId && Number.isFinite(quantity) && quantity > 0) {
          quantities[productId] = (quantities[productId] || 0) + quantity
        }
      }
      return quantities
    }, {})
    return Object.entries(quantitiesByProduct)
      .sort((left, right) => right[1] - left[1])
      .map(([productId]) => productId)
  },
  categories: async () => hasRemoteApi ? (await api.get('/categories')).data : delay(CATEGORIES.filter((category) => category !== 'جميع المنتجات')),
  clients: async () => hasRemoteApi ? (await api.get('/admin/clients')).data : delay(mockClients),
  admins: () => delay(mockAdmins),
  orders: () => delay(mockOrders),
}
