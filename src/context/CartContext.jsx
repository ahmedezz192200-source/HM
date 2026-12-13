import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useAuth } from './AuthContext'
import { usePricing } from './PricingContext'
import { hasRemoteApi } from '../services/api'
import { mockApi, productQueryKey } from '../services/mockApi'

const CartContext = createContext(null)
export function CartProvider({ children }) {
  const [items, setItems] = useState(() => JSON.parse(localStorage.getItem('hm_cart') || '[]'))
  const [productsVersion, setProductsVersion] = useState(0)
  const { user } = useAuth()
  const { data: remoteProducts = [] } = useQuery({
    queryKey: productQueryKey(user),
    queryFn: mockApi.products,
    enabled: hasRemoteApi,
    refetchInterval: hasRemoteApi ? 30_000 : false,
  })
  const { getPrice } = usePricing()
  useEffect(() => localStorage.setItem('hm_cart', JSON.stringify(items)), [items])
  useEffect(() => {
    const refresh = () => setProductsVersion((value) => value + 1)
    window.addEventListener('storage', refresh)
    window.addEventListener('hm-products-updated', refresh)
    return () => {
      window.removeEventListener('storage', refresh)
      window.removeEventListener('hm-products-updated', refresh)
    }
  }, [])
  const products = hasRemoteApi ? remoteProducts : JSON.parse(localStorage.getItem('hm_products') || 'null') || []
  const currentPrice = (item) => {
    const product = products.find((entry) => entry.id === item.id)
    if (hasRemoteApi && !product) return null
    const price = Number(getPrice(product || item))
    return Number.isFinite(price) ? price : null
  }
  const add = (product) => setItems((current) => {
    const existing = current.find((entry) => entry.id === product.id)
    return existing
      ? current.map((entry) => entry.id === product.id ? { ...entry, quantity: entry.quantity + 1 } : entry)
      : [...current, { ...product, quantity: 1 }]
  })
  const updateQuantity = (id, quantity) => setItems((current) =>
    quantity <= 0 ? current.filter((item) => item.id !== id)
      : current.map((item) => item.id === id ? { ...item, quantity: Number(quantity) } : item))
  const clear = () => setItems([])
  const pricingReady = items.every((item) => currentPrice(item) !== null)
  const value = useMemo(() => ({
    items, add, updateQuantity, clear, count: items.reduce((sum, item) => sum + item.quantity, 0),
    total: pricingReady ? items.reduce((sum, item) => sum + currentPrice(item) * item.quantity, 0) : null,
    getItemPrice: currentPrice,
    pricingReady,
  }), [items, getPrice, productsVersion, products, pricingReady])
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>
}
export const useCart = () => useContext(CartContext)
