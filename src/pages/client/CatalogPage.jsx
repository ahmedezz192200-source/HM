 import { useEffect, useMemo, useState } from 'react'
import { useSearchParams, useOutletContext } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Search, SlidersHorizontal } from 'lucide-react'
import { mockApi, productQueryKey } from '../../services/mockApi'
import { useAuth } from '../../context/AuthContext'
import { CATEGORIES } from '../../constants/categories'
import { hasRemoteApi } from '../../services/api'
import ProductCard from '../../components/shared/ProductCard'
import ProductImage from '../../components/shared/ProductImage'
import Logo from '../../components/shared/Logo'
import toast from 'react-hot-toast'

const getStored = (key, fallback) => JSON.parse(localStorage.getItem(key) || 'null') || fallback
export default function CatalogPage() {
  const { search } = useOutletContext()
  const { user } = useAuth()
  const [params, setParams] = useSearchParams()
  const [page, setPage] = useState(1)
  const [pageInput, setPageInput] = useState('')
  const [dataVersion, setDataVersion] = useState(0)
  const [favorites, setFavorites] = useState(() => getStored('hm_favorites', []))
  const { data: seed = [], isLoading, error } = useQuery({ queryKey: productQueryKey(user), queryFn: mockApi.products, refetchInterval: hasRemoteApi ? 30_000 : false })
  const { data: remoteCategories = [] } = useQuery({ queryKey: ['categories'], queryFn: mockApi.categories, enabled: hasRemoteApi })
  const { data: orderPopularity = [], error: popularityError } = useQuery({
    queryKey: ['product-popularity'],
    queryFn: mockApi.productPopularity,
    refetchInterval: hasRemoteApi ? 60_000 : false,
  })
  useEffect(() => {
    const refresh = () => {
      setDataVersion((version) => version + 1)
    }
    window.addEventListener('storage', refresh)
    window.addEventListener('hm-products-updated', refresh)
    return () => {
      window.removeEventListener('storage', refresh)
      window.removeEventListener('hm-products-updated', refresh)
    }
  }, [])
  const products = hasRemoteApi ? seed : getStored('hm_products', seed)
  const visibleCategories = hasRemoteApi
    ? remoteCategories
    : getStored('hm_categories', CATEGORIES.filter((item) => item !== 'جميع المنتجات'))
  const categoryCards = visibleCategories
    .filter((item) => item !== 'جميع المنتجات')
    .map((item) => ({
      name: item,
      image: products.find((product) =>
        product.published &&
        (product.categories?.includes(item) || product.category === item) &&
        product.images?.[0]
      )?.images?.[0],
    }))
  const category = params.get('category') || 'جميع المنتجات'
  const requestedCollection = params.get('collection')
  const collection = ['offers', 'popular'].includes(requestedCollection) ? requestedCollection : ''
  const popularityRank = new Map((Array.isArray(orderPopularity) ? orderPopularity : []).map((productId, index) => [String(productId), index]))
  const offerProducts = products.filter((product) => product.published && product.showInOffers)
  const popularProducts = products
    .filter((product) => product.published && (product.promotePopular || popularityRank.has(String(product.id))))
    .sort((a, b) =>
      Number(Boolean(b.promotePopular)) - Number(Boolean(a.promotePopular)) ||
      (popularityRank.get(String(a.id)) ?? Number.MAX_SAFE_INTEGER) - (popularityRank.get(String(b.id)) ?? Number.MAX_SAFE_INTEGER) ||
      a.name.localeCompare(b.name, 'ar')
    )
  const filtered = useMemo(() => products.filter((product) =>
    product.published && (category === 'جميع المنتجات' || product.categories?.includes(category) || product.category === category) &&
    (!collection ||
      (collection === 'offers' && product.showInOffers) ||
      (collection === 'popular' && (product.promotePopular || popularityRank.has(String(product.id))))) &&
    `${product.name} ${product.category} ${product.brand}`.toLowerCase().includes((search || '').trim().toLowerCase())
  ).sort((a, b) => collection === 'popular'
    ? Number(Boolean(b.promotePopular)) - Number(Boolean(a.promotePopular)) ||
      (popularityRank.get(String(a.id)) ?? Number.MAX_SAFE_INTEGER) - (popularityRank.get(String(b.id)) ?? Number.MAX_SAFE_INTEGER) ||
      a.name.localeCompare(b.name, 'ar')
    : a.name.localeCompare(b.name, 'ar')), [products, category, collection, orderPopularity, search, dataVersion])
  const pages = Math.max(1, Math.ceil(filtered.length / 12))
  const pageNumbers = Array.from(
    { length: Math.min(3, pages) },
    (_, index) => Math.max(1, Math.min(page - 1, pages - 2)) + index,
  )
  const firstVisiblePage = pageNumbers[0]
  const lastVisiblePage = pageNumbers[pageNumbers.length - 1]
  useEffect(() => {
    setPage((current) => Math.min(current, pages))
  }, [pages])
  const goToPage = (event) => {
    event.preventDefault()
    const requestedPage = Number(pageInput)
    if (!Number.isInteger(requestedPage) || requestedPage < 1 || requestedPage > pages) {
      toast.error(`أدخل رقم صفحة من 1 إلى ${pages}`)
      return
    }
    setPage(requestedPage)
    setPageInput('')
  }
  const toggleFavorite = (id) => {
    const next = favorites.includes(id) ? favorites.filter((item) => item !== id) : [...favorites, id]
    setFavorites(next); localStorage.setItem('hm_favorites', JSON.stringify(next))
  }
  const showSections = !collection && category === 'جميع المنتجات' && !(search || '').trim()
  const renderShelf = (title, section, items, emptyMessage) => (
    <section key={section} aria-labelledby={`shelf-${section}`} className="mb-8 rounded-3xl border border-primary/15 bg-gradient-to-b from-primary/10 to-white p-4 sm:p-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id={`shelf-${section}`} className="text-xl font-extrabold text-primary-dark sm:text-2xl">{title}</h2>
        {items.length > 0 && (
          <button type="button" onClick={() => { setParams({ collection: section }); setPage(1) }} className="shrink-0 text-sm font-semibold text-primary-dark underline underline-offset-4 hover:text-primary">
            عرض الكل
          </button>
        )}
      </div>
      {popularityError && section === 'popular' && !items.some((product) => product.promotePopular)
        ? <p role="alert" className="rounded-xl bg-white/80 p-4 text-sm text-gray-700">تعذر تحميل بيانات طلبات العملاء لعرض الأكثر رواجاً.</p>
        : items.length
          ? <>
            {popularityError && section === 'popular' && <p role="alert" className="mb-3 text-sm text-gray-700">تعذر تحديث ترتيب الطلبات؛ تظهر المنتجات التي اختارتها الإدارة يدوياً فقط.</p>}
            <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4">{items.slice(0, 4).map((product) => <ProductCard key={product.id} product={product} favorite={favorites.includes(product.id)} onFavorite={toggleFavorite} />)}</div>
          </>
          : <p className="rounded-xl bg-white/80 p-4 text-sm text-gray-600">{emptyMessage}</p>}
    </section>
  )
  if (isLoading) return <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{Array.from({length:8},(_,i)=><div key={i} className="h-72 animate-pulse rounded-2xl bg-gray-200" />)}</div>
  if (error) return <p role="alert" className="rounded-xl bg-rose-50 p-4 text-rose-700">تعذر تحميل المنتجات. حاول تحديث الصفحة.</p>
  return <div>
    <section className="mb-7 overflow-hidden rounded-3xl bg-gradient-to-l from-primary/20 to-white px-6 py-8 sm:px-10">
      <Logo className="h-12 w-12" /><h1 className="mt-3 text-3xl font-extrabold sm:text-4xl">عناية تستحقها أعمالك</h1>
      <p className="mt-3 max-w-xl text-sm leading-7 text-gray-600">اكتشف مجموعة منتجات التجميل والعناية بأسعار مخصصة لنشاطك التجاري.</p>
    </section>
    <section aria-labelledby="shop-by-category" className="mb-8 rounded-3xl bg-gradient-to-b from-primary/10 to-white px-4 py-5 sm:px-6">
      <div className="mb-5 flex items-center justify-between gap-3">
        <h2 id="shop-by-category" className="text-xl font-extrabold text-gray-900 sm:text-2xl">تسوقي حسب القسم</h2>
        <button
          type="button"
          onClick={() => { setParams({}); setPage(1) }}
          className={`shrink-0 text-sm underline underline-offset-4 transition hover:text-primary ${category === 'جميع المنتجات' && !collection ? 'font-bold text-primary-dark' : 'text-gray-600'}`}
        >
          عرض الكل
        </button>
      </div>
      <div className="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 sm:gap-x-5 lg:grid-cols-6">
        {categoryCards.map(({ name, image }) => (
          <button
            type="button"
            key={name}
            aria-pressed={category === name}
            onClick={() => { setParams({ category: name }); setPage(1) }}
            className="group mx-auto flex w-full max-w-40 flex-col items-center gap-2 text-center"
          >
            <span className={`block aspect-square w-full rounded-full border-[5px] p-1 transition duration-200 group-hover:scale-105 group-hover:border-primary-dark group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-primary ${category === name ? 'border-primary-dark bg-primary/20' : 'border-primary/20 bg-white'}`}>
              <span className="block h-full w-full overflow-hidden rounded-full bg-gradient-to-br from-primary/10 to-primary/20">
                <ProductImage src={image} alt="" className="h-full w-full object-cover" />
              </span>
            </span>
            <span className={`text-xs font-semibold leading-5 sm:text-sm ${category === name ? 'text-primary-dark' : 'text-gray-800'}`}>{name}</span>
          </button>
        ))}
      </div>
    </section>
    {showSections && <>
      {renderShelf('عروض مميزة', 'offers', offerProducts, 'لم يتم اختيار منتجات للعروض المميزة بعد. حدّدها من نموذج المنتج في لوحة الإدارة.')}
      {renderShelf('الأكثر رواجاً', 'popular', popularProducts, 'ستظهر المنتجات هنا حسب كميات الطلبات غير الملغاة، ويمكن للإدارة إبراز منتجات يدوياً.')}
    </>}
    <div className="mb-5">
      <h2 className="text-xl font-extrabold">{collection === 'offers' ? 'عروض مميزة' : collection === 'popular' ? 'الأكثر رواجاً' : category} <span className="text-sm font-normal text-gray-500">({filtered.length} منتج)</span></h2>
    </div>
    <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4">{filtered.slice((page - 1) * 12, page * 12).map((product) => <ProductCard key={product.id} product={product} favorite={favorites.includes(product.id)} onFavorite={toggleFavorite} />)}</div>
    {!filtered.length && <div className="rounded-xl bg-white p-10 text-center text-gray-500"><SlidersHorizontal className="mx-auto mb-2" />لا توجد منتجات مطابقة.</div>}
    <nav aria-label="التنقل بين صفحات المنتجات" className="mt-9 flex w-full flex-wrap items-center justify-center gap-2">
      <button
        type="button"
        aria-label="الصفحة السابقة"
        disabled={page === 1}
        onClick={() => setPage((current) => Math.max(1, current - 1))}
        className="flex h-10 items-center gap-1 rounded-xl border border-gray-200 bg-white px-3 text-sm font-semibold text-gray-600 shadow-sm transition hover:border-primary hover:text-primary-dark disabled:cursor-not-allowed disabled:opacity-40"
      >
        <ChevronRight size={17} />
        <span className="hidden sm:inline">السابق</span>
      </button>
      <div className="flex items-center gap-1" dir="ltr">
        {firstVisiblePage > 1 && (
          <>
            <button
              type="button"
              aria-label="الصفحة 1"
              onClick={() => setPage(1)}
              className="h-9 min-w-8 rounded-xl px-1 text-sm font-bold text-gray-500 transition hover:bg-primary/10 hover:text-primary-dark sm:h-10 sm:min-w-10 sm:px-2"
            >
              1
            </button>
            {firstVisiblePage > 2 && <span aria-hidden="true" className="px-1 text-gray-400">…</span>}
          </>
        )}
        {pageNumbers.map((pageNumber) => (
          <button
            type="button"
            key={pageNumber}
            aria-label={`الصفحة ${pageNumber}`}
            aria-current={pageNumber === page ? 'page' : undefined}
            onClick={() => setPage(pageNumber)}
            className={`h-9 min-w-8 rounded-xl px-1 text-sm font-bold transition sm:h-10 sm:min-w-10 sm:px-2 ${
              pageNumber === page
                ? 'bg-primary text-white shadow-sm'
                : 'text-gray-500 hover:bg-primary/10 hover:text-primary-dark'
            }`}
          >
            {pageNumber}
          </button>
        ))}
        {lastVisiblePage < pages && (
          <>
            {lastVisiblePage < pages - 1 && <span aria-hidden="true" className="px-1 text-gray-400">…</span>}
            <button
              type="button"
              aria-label={`الصفحة ${pages}`}
              onClick={() => setPage(pages)}
              className="h-9 min-w-8 rounded-xl px-1 text-sm font-bold text-gray-500 transition hover:bg-primary/10 hover:text-primary-dark sm:h-10 sm:min-w-10 sm:px-2"
            >
              {pages}
            </button>
          </>
        )}
      </div>
      <button
        type="button"
        aria-label="الصفحة التالية"
        disabled={page === pages}
        onClick={() => setPage((current) => Math.min(pages, current + 1))}
        className="flex h-10 items-center gap-1 rounded-xl border border-gray-200 bg-white px-3 text-sm font-semibold text-gray-600 shadow-sm transition hover:border-primary hover:text-primary-dark disabled:cursor-not-allowed disabled:opacity-40"
      >
        <span className="hidden sm:inline">التالي</span>
        <ChevronLeft size={17} />
      </button>
      <span className="mr-1 whitespace-nowrap text-xs text-gray-400 sm:text-sm">{page} من {pages}</span>
      <form onSubmit={goToPage} className="flex h-10 basis-full items-center justify-center overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15 sm:mr-2 sm:basis-auto">
        <label htmlFor="page-number" className="sr-only">الانتقال إلى رقم الصفحة</label>
        <input
          id="page-number"
          type="number"
          min="1"
          max={pages}
          value={pageInput}
          onChange={(event) => setPageInput(event.target.value)}
          placeholder="رقم الصفحة"
          className="w-20 bg-transparent px-2 text-center text-xs outline-none sm:w-24 sm:text-sm"
        />
        <button
          type="submit"
          aria-label="اذهب إلى الصفحة"
          className="flex h-full items-center gap-1 bg-gray-50 px-2 text-xs font-semibold text-gray-600 transition hover:bg-primary/10 hover:text-primary-dark sm:px-3"
        >
          <Search size={15} />
          <span className="hidden sm:inline">اذهب</span>
        </button>
      </form>
    </nav>
  </div>
}
