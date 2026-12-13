import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'react-hot-toast'
import App from './App'
import { AuthProvider } from './context/AuthContext'
import { PricingProvider } from './context/PricingContext'
import { CartProvider } from './context/CartContext'
import { NotificationProvider } from './context/NotificationContext'
import { CATEGORIES } from './constants/categories'
import './utils/migrateLegacyStorage'
import './index.css'

const catalogVersion = 'csv-2026-10-29-v1'
if (localStorage.getItem('hm_catalog_version') !== catalogVersion) {
  localStorage.removeItem('hm_products')
  localStorage.removeItem('hm_cart')
  localStorage.removeItem('hm_favorites')
  localStorage.removeItem('hm_compare')
  const categories = [...new Set([
    ...CATEGORIES.filter((category) => category !== 'جميع المنتجات'),
  ])]
  if (localStorage.getItem('hm_categories') === null) {
    localStorage.setItem('hm_categories', JSON.stringify(categories))
  }
  localStorage.setItem('hm_catalog_version', catalogVersion)
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 60_000, retry: 1, refetchOnWindowFocus: false } },
})

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <PricingProvider>
          <CartProvider>
            <NotificationProvider>
              <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <App />
                <Toaster position="top-center" toastOptions={{ duration: 3500 }} />
              </BrowserRouter>
            </NotificationProvider>
          </CartProvider>
        </PricingProvider>
      </AuthProvider>
    </QueryClientProvider>
  </React.StrictMode>,
)
