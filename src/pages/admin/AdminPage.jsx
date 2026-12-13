import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import { AlertTriangle, Check, ClipboardList, Download, ImagePlus, Package, Pencil, Plus, RefreshCw, Save, ShieldCheck, Trash2, Users } from 'lucide-react'
import toast from 'react-hot-toast'
import { mockApi, productQueryKey } from '../../services/mockApi'
import api, { hasRemoteApi } from '../../services/api'
import { useAuth } from '../../context/AuthContext'
import { useNotifications } from '../../context/NotificationContext'
import { CATEGORIES } from '../../constants/categories'
import { TIERS, formatCurrency } from '../../constants/tiers'
import { mockOrders } from '../../data/mockOrders'
import { isLowStock } from '../../utils/inventory'
import { parseProductImport, productImportHeaders, tierHeaders } from '../../utils/productImport'
import AdminAssistant from '../../components/admin/AdminAssistant'

const statusNames = { pending:'قيد المراجعة', active:'نشط', suspended:'موقوف', rejected:'مرفوض' }
const orderNames = { pending:'قيد المراجعة', confirmed:'مؤكد', shipped:'تم الشحن', delivered:'تم التسليم', cancelled:'ملغي' }
const getStored = (key, fallback) => JSON.parse(localStorage.getItem(key) || 'null') || fallback
const isLegacyImageUrl = (image) => /^https?:\/\/(?:www\.)?hawaacosmetics\.com\/wp-content\/uploads\//i.test(image)
const normalizeImageList = (value) => {
  if (Array.isArray(value)) return value.map((image) => String(image).trim()).filter((image) => image && !isLegacyImageUrl(image))
  if (typeof value === 'string') return value.split(/[\n,|]/).map((image) => image.trim()).filter((image) => image && !isLegacyImageUrl(image))
  return []
}
const readProductImage = async (file) => {
  if (!file.type.startsWith('image/')) throw new Error('يرجى اختيار ملف صورة صالح.')
  if (file.size > 10 * 1024 * 1024) throw new Error('حجم الصورة يتجاوز الحد المسموح (10 ميجابايت).')

  const objectUrl = URL.createObjectURL(file)
  const image = new Image()
  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve
      image.onerror = () => reject(new Error('تعذر فتح الصورة. جرّب ملفاً آخر.'))
      image.src = objectUrl
    })
    const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.84)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}
const normalizeProductImageState = (product) => ({
  ...product,
  images: normalizeImageList(product?.images),
})
const getExcludedProducts = (products) => products
  .map((product) => normalizeProductImageState(product))
  .filter((product) => product.images.length === 0)
  .map((product) => ({
    id: product.id,
    name: product.name,
    sku: product.sku || '—',
    category: product.category || 'غير محدد',
  }))
const storeExcludedProducts = (products) => {
  localStorage.setItem('hm_excluded_products', JSON.stringify(getExcludedProducts(products)))
}
const recordAudit = async (entry) => {
  const actor = JSON.parse(localStorage.getItem('hm_user') || 'null')?.name || 'مدير النظام'
  if (hasRemoteApi) {
    try {
      await api.post('/admin/audit', { actor, ...entry })
      window.dispatchEvent(new Event('hm-audit-updated'))
    } catch (error) {
      console.error('Unable to save audit entry:', error)
    }
    return
  }
  const logs = getStored('hm_audit', [])
  localStorage.setItem('hm_audit', JSON.stringify([{ id:`${Date.now()}-${Math.random().toString(36).slice(2,8)}`, actor, date:new Date().toISOString(), ...entry }, ...logs]))
}
const card = 'rounded-2xl border border-gray-100 bg-white p-5 shadow-soft'

function DataTable({ columns, data }) {
  const table = useReactTable({ data, columns, getCoreRowModel: getCoreRowModel() })
  return <div className="overflow-x-auto rounded-2xl border bg-white"><table className="w-full text-right text-sm">
    <thead className="bg-gray-50">{table.getHeaderGroups().map(group=><tr key={group.id}>{group.headers.map(header=><th key={header.id} className="whitespace-nowrap p-4 font-bold">{flexRender(header.column.columnDef.header,header.getContext())}</th>)}</tr>)}</thead>
    <tbody>{table.getRowModel().rows.map(row=><tr key={row.id} className="border-t">{row.getVisibleCells().map(cell=><td key={cell.id} className="whitespace-nowrap p-3">{flexRender(cell.column.columnDef.cell,cell.getContext())}</td>)}</tr>)}</tbody>
  </table></div>
}

function Dashboard({ users, products, orders }) {
  const activeOrders = orders.filter(o=>!['delivered','cancelled'].includes(o.status))
  const pendingOrders = orders.filter(o=>o.status==='pending')
  const activeClients = users.filter(user=>user.status==='active')
  const lowStock = products.filter(isLowStock)
  const confirmedRevenue = orders.filter(order=>['confirmed','shipped','delivered'].includes(order.status)).reduce((sum,order)=>sum+Number(order.total||0),0)
  const stats = [
    {label:'إجمالي الطلبات',value:orders.length,note:'كل الطلبات المسجلة',Icon:Package,to:'/admin/orders',filter:'all',tone:'bg-sky-50 text-sky-700'},
    {label:'طلبات قيد التنفيذ',value:activeOrders.length,note:`منها ${pendingOrders.length} بانتظار المراجعة`,Icon:ClipboardList,to:'/admin/orders',filter:'follow-up',tone:'bg-amber-50 text-amber-700'},
    {label:'العملاء النشطون',value:activeClients.length,note:`${users.filter(user=>user.status==='pending').length} طلبات انضمام جديدة`,Icon:Users,to:'/admin/users',filter:'pending',tone:'bg-emerald-50 text-emerald-700'},
    {label:'مخزون منخفض',value:lowStock.length,note:'منتجات تحتاج إلى متابعة',Icon:AlertTriangle,to:'/admin/products',filter:'low-stock',tone:'bg-rose-50 text-rose-700'},
  ]
  return <div className="space-y-6">
    <header className="flex flex-wrap items-end justify-between gap-3 rounded-2xl bg-gradient-to-l from-primary/15 via-white to-white p-6">
      <div><p className="text-sm font-bold text-primary-dark">نظرة عامة على نشاط المتجر</p><h1 className="mt-1 text-2xl font-extrabold">لوحة التحكم</h1><p className="mt-2 text-sm text-gray-500">تابع الطلبات والعملاء وحالة المخزون من مكان واحد.</p></div>
      <p className="text-sm text-gray-500">{new Intl.DateTimeFormat('ar-EG',{dateStyle:'full'}).format(new Date())}</p>
    </header>
    <section aria-label="إحصائيات المتجر" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {stats.map(({label,value,note,Icon,to,filter,tone})=><Link key={label} to={`${to}?filter=${filter}`} aria-label={`${label}: ${value}`} className={`${card} block transition hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-primary`}>
        <div className="flex items-start justify-between gap-3"><div><p className="text-sm text-gray-500">{label}</p><p className="mt-3 text-3xl font-extrabold">{value}</p></div><span className={`rounded-xl p-3 ${tone}`}><Icon size={21}/></span></div>
        <p className="mt-3 text-xs text-gray-500">{note}</p><span className="mt-4 block text-xs font-bold text-primary-dark">عرض التفاصيل ←</span>
      </Link>)}
    </section>
    <section className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
      <div className={card}>
        <div className="mb-4 flex items-center justify-between gap-3"><div><h2 className="font-extrabold">أحدث الطلبات</h2><p className="mt-1 text-xs text-gray-500">آخر الطلبات المسجلة على المتجر</p></div><Link to="/admin/orders" className="text-sm font-bold text-primary-dark">كل الطلبات</Link></div>
        {orders.length ? <div className="overflow-x-auto"><table className="w-full min-w-[480px] text-right text-sm"><thead className="text-xs text-gray-500"><tr><th className="py-3">رقم الطلب</th><th className="py-3">العميل</th><th className="py-3">الإجمالي</th><th className="py-3">الحالة</th></tr></thead><tbody>{orders.slice(0,6).map(order=><tr key={order.id} className="border-t"><td className="py-3 font-bold">{order.id}</td><td className="py-3">{order.clientName}</td><td className="py-3">{formatCurrency(order.total)}</td><td className="py-3"><span className="whitespace-nowrap rounded-full bg-gray-100 px-2.5 py-1 text-xs">{orderNames[order.status]||order.status}</span></td></tr>)}</tbody></table></div> : <p className="rounded-xl bg-gray-50 p-6 text-center text-sm text-gray-500">لا توجد طلبات حتى الآن.</p>}
      </div>
      <div className="space-y-5">
        <section className="rounded-2xl bg-ink p-5 text-white shadow-soft"><div className="flex items-center gap-3"><span className="rounded-xl bg-white/10 p-3 text-primary"><ShieldCheck size={21}/></span><div><p className="text-sm text-white/70">قيمة الطلبات المؤكدة وما بعدها</p><p className="mt-1 text-2xl font-extrabold">{formatCurrency(confirmedRevenue)}</p></div></div><p className="mt-4 text-xs text-white/60">محسوبة للطلبات المؤكدة أو المشحونة أو التي تم تسليمها.</p></section>
        <section className={card}><div className="mb-3 flex items-center justify-between gap-3"><div><h2 className="font-extrabold">تنبيه المخزون</h2><p className="mt-1 text-xs text-gray-500">المنتجات التي يقل مخزونها عن 5 قطع</p></div><Link to="/admin/products?filter=low-stock" aria-label="عرض منتجات المخزون المنخفض" className="text-sm font-bold text-primary-dark">عرض الكل</Link></div>
          {lowStock.length ? lowStock.slice(0,5).map(product=><div key={product.id} className="flex items-center justify-between gap-3 border-t py-3 text-sm"><span className="line-clamp-1">{product.name}</span><span className="shrink-0 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-800">{product.stock} قطع</span></div>) : <p className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-700">المخزون جيد، لا توجد منتجات منخفضة.</p>}
        </section>
      </div>
    </section>
    <AdminAssistant/>
  </div>
}

function UsersAdmin({ users, updateClient }) {
  const [searchParams,setSearchParams]=useSearchParams()
  const filter=searchParams.get('filter')
  const visibleUsers=filter==='pending'?users.filter(user=>user.status==='pending'):users
  const { addNotification } = useNotifications()
  const applyClientUpdate=async(client,updates,field,newValue,successMessage,notification)=>{
    try{
      const updatedClient=await updateClient(client.id,updates)
      recordAudit({entity:client.name,field,oldValue:field==='الشريحة السعرية'?TIERS.find(t=>t.id===client.tier)?.label:statusNames[client.status],newValue})
      if(notification&&!hasRemoteApi)addNotification(notification,{audience:'client',recipientId:client.id})
      toast.success(successMessage)
      if(updatedClient?.notificationDelivery){
        const {sms,whatsapp}=updatedClient.notificationDelivery
        if(sms==='sent'&&whatsapp==='sent')toast.success('تم إرسال رسالة القبول عبر SMS وWhatsApp.')
        else toast.error('تم قبول الحساب، لكن تعذر إرسال إحدى الرسالتين. راجع إعدادات Twilio وسجل الخادم.')
      }
    }catch(error){
      console.error(error)
      toast.error(error.response?.data?.message||'تعذر حفظ تحديث العميل.')
    }
  }
  const columns = useMemo(()=>[
    {accessorKey:'name',header:'النشاط التجاري'},
    {accessorKey:'phone',header:'رقم الهاتف'},
    {accessorKey:'status',header:'الحالة',cell:({row})=><span className="rounded-full bg-gray-100 px-2 py-1">{statusNames[row.original.status] || row.original.status}</span>},
    {id:'tier',header:'الشريحة السعرية',cell:({row})=><select aria-label={`الشريحة السعرية لـ ${row.original.name}`} value={row.original.tier} onChange={e=>{const tier=TIERS.find(t=>t.id===e.target.value);applyClientUpdate(row.original,{tier:e.target.value},'الشريحة السعرية',tier?.label,'تم تحديث الشريحة والأسعار فوراً','تم تحديث بيانات حسابك. سجل الدخول للاطلاع على التحديثات.')}} className="rounded-lg border px-2 py-1">{TIERS.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select>},
    {id:'actions',header:'إجراءات',cell:({row})=><div className="flex gap-1">{row.original.status!=='active'&&<button title="موافقة" onClick={()=>applyClientUpdate(row.original,{status:'active'},'الحالة','نشط','تم اعتماد العميل','تم قبول طلبك. يمكنك الآن تسجيل الدخول إلى بوابة HM للأعمال.')} className="rounded-lg bg-emerald-50 p-2 text-emerald-700"><Check size={15}/></button>}<button onClick={()=>{const reason=window.prompt('سبب رفض الطلب؟','يرجى استكمال المستندات المطلوبة');if(reason===null)return;applyClientUpdate(row.original,{status:'rejected',rejectionReason:reason},'الحالة',`مرفوض: ${reason}`,'تم رفض الطلب')}} className="rounded-lg bg-rose-50 px-2 py-1 text-xs text-rose-700">رفض</button><button onClick={()=>{const status=row.original.status==='suspended'?'active':'suspended';applyClientUpdate(row.original,{status},'الحالة',statusNames[status],status==='active'?'تم تفعيل العميل':'تم إيقاف العميل')}} className="rounded-lg bg-gray-100 px-2 py-1 text-xs">{row.original.status==='suspended'?'تفعيل':'إيقاف'}</button></div>},
  ],[updateClient,addNotification])
  return <><div className="mb-5 flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-extrabold">{filter==='pending'?'عملاء بانتظار الموافقة':'إدارة العملاء'}</h1>{filter&&<button onClick={()=>setSearchParams({})} className="rounded-lg border bg-white px-3 py-2 text-sm">عرض كل العملاء</button>}</div><p className="mb-4 text-sm text-gray-500">اعتماد الحسابات وتحديد الشريحة السعرية مسؤولية الإدارة فقط. ({visibleUsers.length})</p><DataTable columns={columns} data={visibleUsers}/></>
}

function ProductsAdmin({ products, onSave, onSaveImages, onSyncWoo }) {
  const [searchParams,setSearchParams]=useSearchParams()
  const lowStockOnly=searchParams.get('filter')==='low-stock'
  const [query,setQuery]=useState('')
  const [page,setPage]=useState(1)
  const [draft,setDraft]=useState(null)
  const [adding,setAdding]=useState(false)
  const [isSaving,setIsSaving]=useState(false)
  const [isSyncingWoo,setIsSyncingWoo]=useState(false)
  const pageSize=50
  const visible=useMemo(()=>products.filter(p=>(!lowStockOnly||isLowStock(p))&&(p.name.includes(query)||String(p.sku||'').toLowerCase().includes(query.toLowerCase()))),[products,lowStockOnly,query])
  const pageCount=Math.max(1,Math.ceil(visible.length/pageSize))
  const pageProducts=visible.slice((page-1)*pageSize,page*pageSize)
  const saveProduct=async(product)=>{
    if(!product.name.trim()){toast.error('اسم المنتج مطلوب');return}
    const normalizedProduct = normalizeProductImageState({
      ...product,
      images: normalizeImageList(product.images || product.image || ''),
      image: undefined,
      prices: {
        pharmacies: Number(product.prices?.pharmacies ?? 0),
        wholesale: Number(product.prices?.wholesale ?? 0),
        retail: Number(product.prices?.retail ?? 0),
        list: Number(product.prices?.list ?? 0),
        companies: Number(product.prices?.companies ?? 0),
      },
    })
    let next
    if(product.id) next=products.map(p=>p.id===product.id?normalizedProduct:p)
    else next=[{...normalizedProduct,id:`PR-${Date.now()}`,sku:`NR-${Date.now()}`,stock:Number(product.stock)||0,category:product.category||CATEGORIES[0],unit:'قطعة',published:true,available:true,featured:false,showInOffers:false,promotePopular:false,consumerPrice:0},...products]
    setIsSaving(true)
    try{await onSave(next);setDraft(null);setAdding(false);toast.success('تم حفظ المنتج')}
    catch(error){console.error(error);toast.error(error.response?.data?.message||'تعذر حفظ المنتج. حاول مرة أخرى.')}
    finally{setIsSaving(false)}
  }
  const deleteProduct=async(product)=>{if(!window.confirm(`حذف ${product.name}؟`))return;setIsSaving(true);try{await onSave(products.filter(p=>p.id!==product.id));toast.success('تم حذف المنتج')}catch(error){console.error(error);toast.error(error.response?.data?.message||'تعذر حذف المنتج.')}finally{setIsSaving(false)}}
  const syncWooProducts=async()=>{
    setIsSyncingWoo(true)
    try{
      const result=await onSyncWoo()
      toast.success(`اكتملت المزامنة: ${result.created} جديد، ${result.updated} محدّث، ${result.skippedWithoutSku} بدون SKU.`)
    }catch(error){
      console.error('WooCommerce catalog sync failed:',error)
      toast.error(error.response?.data?.message||'تعذرت مزامنة منتجات WooCommerce.')
    }finally{
      setIsSyncingWoo(false)
    }
  }
  return <><div className="mb-5 flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-extrabold">{lowStockOnly?'منتجات المخزون المنخفض':'إدارة المنتجات'}</h1><div className="flex flex-wrap gap-2">{lowStockOnly&&<button onClick={()=>setSearchParams({})} className="rounded-xl border bg-white px-3 py-2 text-sm">عرض كل المنتجات</button>}{hasRemoteApi&&<button disabled={isSyncingWoo} onClick={syncWooProducts} className="flex items-center gap-2 rounded-xl border bg-white px-4 py-2.5 text-sm font-bold disabled:opacity-50"><RefreshCw size={16} className={isSyncingWoo?'animate-spin':''}/>{isSyncingWoo?'جارٍ مزامنة WooCommerce...':'مزامنة منتجات WooCommerce'}</button>}<button onClick={()=>{setDraft({id:`PR-${Date.now()}`,name:'',sku:`NR-${Date.now()}`,shortDescription:'',stock:0,category:CATEGORIES[0],images:[],published:true,available:true,featured:false,showInOffers:false,promotePopular:false,prices:{pharmacies:0,wholesale:0,retail:0,list:0,companies:0},consumerPrice:0});setAdding(true)}} className="flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-white"><Plus size={17}/>إضافة منتج</button></div></div>
    <input value={query} onChange={e=>{setQuery(e.target.value);setPage(1)}} placeholder="ابحث باسم المنتج أو SKU" className="mb-4 w-full rounded-xl border bg-white px-4 py-3 sm:max-w-sm"/>
    {(draft||adding)&&<ProductForm product={draft} onChange={setDraft} onCancel={()=>{setDraft(null);setAdding(false)}} onSave={saveProduct} onSaveImages={onSaveImages} canSaveImages={products.some(product=>product.id===draft?.id)} isSaving={isSaving}/>}
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm text-gray-500"><span>عرض {visible.length?((page-1)*pageSize+1):0}–{Math.min(page*pageSize,visible.length)} من {visible.length} منتج</span>{!visible.length&&<span>لا توجد منتجات مطابقة.</span>}</div>
    <div className="overflow-x-auto rounded-2xl bg-white shadow-soft"><table className="w-full min-w-[1180px] text-right text-sm"><thead className="bg-gray-50"><tr>{['المنتج','SKU','المخزون',...TIERS.map(t=>t.label),'إجراءات'].map(x=><th key={x} className="p-3">{x}</th>)}</tr></thead><tbody>{pageProducts.map(p=><tr className="border-t" key={p.id}><td className="p-3 font-semibold">{p.name}</td><td className="p-3">{p.sku}</td><td className="p-3">{p.stock??'غير محدد'}</td>{TIERS.map(t=><td className="p-3" key={t.id}>{formatCurrency(p.prices[t.id])}</td>)}<td className="p-3"><button onClick={()=>{setDraft({...p, images: normalizeImageList(p.images)});setAdding(false)}} className="ml-2 rounded-lg border px-3 py-1.5">تعديل</button><button onClick={()=>deleteProduct(p)} className="rounded-lg bg-rose-50 p-2 text-rose-600" aria-label="حذف"><Trash2 size={15}/></button></td></tr>)}</tbody></table></div>
    {pageCount>1&&<nav aria-label="صفحات المنتجات" className="mt-4 flex items-center justify-center gap-3"><button type="button" disabled={page===1} onClick={()=>setPage(value=>Math.max(1,value-1))} className="rounded-lg border bg-white px-4 py-2 text-sm disabled:opacity-40">السابق</button><span className="text-sm text-gray-600">صفحة {page} من {pageCount}</span><button type="button" disabled={page===pageCount} onClick={()=>setPage(value=>Math.min(pageCount,value+1))} className="rounded-lg border bg-white px-4 py-2 text-sm disabled:opacity-40">التالي</button></nav>}
  </>
}

function ProductForm({ product, onChange, onCancel, onSave, onSaveImages, canSaveImages, isSaving }) {
  const [isProcessingImage,setIsProcessingImage]=useState(false)
  const set=(field,value)=>onChange({...product,[field]:value})
  const images = normalizeImageList(product?.images)
  const uploadedImages = images.filter((image)=>image.startsWith('data:image/'))
  const linkedImages = images.filter((image)=>!image.startsWith('data:image/'))
  const previewImage = images[0]
  const uploadImage=async(file)=>{
    if(!file)return
    setIsProcessingImage(true)
    try{
      const image=await readProductImage(file)
      const nextImages=[image,...images]
      if(canSaveImages)await onSaveImages(product.id,nextImages)
      set('images',nextImages)
      toast.success(canSaveImages?'تم حفظ الصورة تلقائياً في قاعدة البيانات':'تم تجهيز الصورة للمنتج')
    }catch(error){
      console.error('Unable to process product image:',error)
      toast.error(error.message||'تعذر قراءة الصورة.')
    }finally{
      setIsProcessingImage(false)
    }
  }
  return <form onSubmit={e=>{e.preventDefault();onSave(product)}} className={`${card} mb-5 grid gap-3 sm:grid-cols-2`}>
    <label className="text-sm">اسم المنتج<input required value={product.name} onChange={e=>set('name',e.target.value)} className="mt-1 w-full rounded-lg border p-2"/></label>
    <label className="text-sm">التصنيف<select value={product.category||CATEGORIES[0]} onChange={e=>set('category',e.target.value)} className="mt-1 w-full rounded-lg border p-2">{CATEGORIES.filter(c=>c!=='جميع المنتجات').map(c=><option key={c}>{c}</option>)}</select></label>
    <label className="text-sm">المخزون<input type="number" min="0" value={product.stock} onChange={e=>set('stock',Number(e.target.value))} className="mt-1 w-full rounded-lg border p-2"/></label>
    {TIERS.map(t=><label key={t.id} className="text-sm">سعر البيع - {t.label}<input type="number" min="0" value={product.prices?.[t.id] ?? 0} onChange={e=>onChange({...product,prices:{...(product.prices||{}),[t.id]:Number(e.target.value)}})} className="mt-1 w-full rounded-lg border p-2"/></label>)}
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(product.showInOffers)} onChange={e=>set('showInOffers',e.target.checked)} className="h-4 w-4 accent-primary"/>إظهار في «عروض مميزة»</label>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(product.promotePopular)} onChange={e=>set('promotePopular',e.target.checked)} className="h-4 w-4 accent-primary"/>إبراز يدوياً في «الأكثر رواجاً»</label>
    <label className="text-sm sm:col-span-2">روابط الصور (افصل بينها بفاصلة)<input value={linkedImages.join(', ')} onChange={e=>set('images',[...uploadedImages,...normalizeImageList(e.target.value)])} placeholder="https://example.com/image.jpg" className="mt-1 w-full rounded-lg border p-2"/></label>
    <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
      <label className={`cursor-pointer rounded-lg border px-4 py-2 text-sm font-bold ${isProcessingImage?'pointer-events-none opacity-50':''}`}>
        {isProcessingImage?'جارٍ تجهيز الصورة...':'اختيار صورة من الجهاز'}
        <input type="file" accept="image/*" className="hidden" disabled={isProcessingImage||isSaving} onChange={event=>{const file=event.target.files?.[0];event.target.value='';void uploadImage(file)}}/>
      </label>
      <span className="text-xs text-gray-500">تُضبط أبعاد الصورة تلقائياً، وبحد أقصى 1200 بكسل.</span>
    </div>
    {previewImage && <div className="sm:col-span-2 rounded-xl border bg-gray-50 p-3"><div className="flex items-center gap-3"><img src={previewImage} alt={product.name || 'معاينة الصورة'} className="h-24 w-24 rounded-xl border bg-white object-contain" /><span className="text-xs text-gray-500">ستظهر الصورة داخل مساحة المنتج مع الحفاظ على أبعادها.</span></div></div>}
    <div className="flex gap-2 sm:col-span-2"><button disabled={isSaving||isProcessingImage} className="rounded-lg bg-primary px-4 py-2 font-bold text-white disabled:opacity-50">{isSaving?'جارٍ الحفظ...':'حفظ'}</button><button type="button" disabled={isSaving||isProcessingImage} onClick={onCancel} className="rounded-lg border px-4 py-2 disabled:opacity-50">إلغاء</button></div>
  </form>
}

function ImportAdmin({ products, onSave }) {
  const [rows,setRows]=useState([])
  const [errors,setErrors]=useState([])
  const [message,setMessage]=useState('')
  const [isSaving,setIsSaving]=useState(false)
  const readFile=async(file)=>{
    setMessage('');setErrors([]);setRows([])
    if(file.size>10*1024*1024){setMessage('حجم الملف يتجاوز الحد المسموح (10 ميجابايت).');return}
    try{
      const { products: importedProducts, errors: parseErrors } = await parseProductImport(await file.arrayBuffer())
      setRows(importedProducts)
      setErrors(parseErrors)
      if (importedProducts.length) {
        const productsWithImages=importedProducts.filter(product=>product.images.length).length
        setMessage(`تمت قراءة ${importedProducts.length} صفاً، منها ${productsWithImages} منتجاً له صورة. سيتم استبدال بيانات المنتجات القديمة بالكامل؛ أي صور أو بيانات غير موجودة في الملف لن تُحفظ.`)
      } else if (parseErrors.length) setMessage(parseErrors[0])
    }catch(error){console.error(error);setMessage('تعذر قراءة الملف. تأكد أن الملف CSV أو Excel صالح.')}
  }
  const importRows=async()=>{
    if(errors.length){toast.error('أصلح أخطاء التحقق قبل الحفظ');return}
    const confirmed=window.confirm(`تأكيد استبدال كتالوج المنتجات؟\n\nسيتم حذف بيانات المنتجات الحالية (${products.length} منتجاً) وإضافة ${rows.length} منتجاً من الملف. الصور والبيانات غير الموجودة في الملف لن تُحفظ.\n\nالطلبات والعملاء وباقي بيانات النظام لن تتأثر.`)
    if(!confirmed)return
    setIsSaving(true)
    try{
      await onSave(rows)
      setRows([])
      setMessage(`تم تحديث الكتالوج بنجاح بـ ${rows.length} منتجاً.`)
      toast.success('تم تحديث كتالوج المنتجات')
    }catch(error){
      console.error(error)
      setMessage(error.response?.data?.message||'تعذر حفظ الكتالوج. لم يتم تغيير المنتجات الحالية.')
      toast.error(error.response?.data?.message||'تعذر حفظ الكتالوج.')
    }finally{setIsSaving(false)}
  }
  const exportProducts=async(format)=>{
    try{
      const XLSX=await import('xlsx')
      const rows=products.map(product=>({
        'المعرف':product.id,
        'رمز المنتج SKU':product.sku||'',
        'الاسم':product.name||'',
        'وصف قصير':product.shortDescription||'',
        'الوصف':product.description||'',
        'تم النشر':product.published?1:0,
        'هل هي مميزة':product.featured?1:0,
        'عرض مميز':product.showInOffers?1:0,
        'إبراز الأكثر رواجاً':product.promotePopular?1:0,
        'متوفر':product.available?1:0,
        'المخزون':product.stock??'',
        'التصنيفات':(product.categories?.length?product.categories:[product.category]).filter(Boolean).join(', '),
        'العلامات التجارية':product.brand||'',
        'الصور':(product.images||[]).join(', '),
        ...Object.fromEntries(TIERS.map(tier=>[tierHeaders[tier.id],Number(product.prices?.[tier.id]??0)])),
        'السعر الافتراضي':Number(product.consumerPrice??0),
      }))
      const worksheet=XLSX.utils.json_to_sheet(rows,{header:productImportHeaders})
      const workbook=XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(workbook,worksheet,'المنتجات')
      if(format==='csv'){
        const csv=`\uFEFF${XLSX.utils.sheet_to_csv(worksheet)}`
        const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}))
        const link=document.createElement('a')
        link.href=url
        link.download='hm-products.csv'
        link.click()
        window.setTimeout(()=>URL.revokeObjectURL(url),1000)
      }else XLSX.writeFile(workbook,'hm-products.xlsx')
      toast.success(`تم تنزيل الكتالوج بصيغة ${format.toUpperCase()}`)
    }catch(error){
      console.error(error)
      toast.error('تعذر تجهيز ملف المنتجات للتنزيل.')
    }
  }
  const downloadTemplate=async()=>{try{const XLSX=await import('xlsx');const ws=XLSX.utils.aoa_to_sheet([productImportHeaders]);const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'المنتجات');XLSX.writeFile(wb,'hm-products-template.xlsx')}catch(error){console.error(error);toast.error('تعذر تنزيل قالب الاستيراد.')}}
  return <><h1 className="mb-5 text-2xl font-extrabold">استيراد المنتجات من Excel</h1><div className={card}>
    <p className="text-sm leading-7 text-gray-600">ارفع ملف CSV أو Excel (.xlsx أو .xls). يقبل قالب الموقع وملفات WooCommerce مثل «تحديث 41.csv». السعر الافتراضي يصبح سعر المستهلك، وملفات الموقع التي تتضمن أعمدة الشرائح تحفظ أسعارها كلٌّ على حدة. أما سعر التخفيض في ملف WooCommerce فيُستخدم لكل الشرائح.</p>
    <p role="note" className="my-3 rounded-xl bg-amber-50 p-3 text-sm leading-6 text-amber-800">اعتماد الملف يستبدل بيانات المنتجات الحالية بالكامل، بما فيها الصور التي لا يحتوي عليها الملف. سيظهر تأكيد قبل التنفيذ. الطلبات والعملاء وباقي بيانات النظام لن تتأثر.</p>
    <div className="my-4 flex flex-wrap gap-3"><label className="cursor-pointer rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-white">اختيار ملف CSV أو Excel<input type="file" accept=".csv,.xlsx,.xls,text/csv" className="hidden" onChange={e=>{const file=e.target.files?.[0];if(file)readFile(file);e.target.value=''}}/></label><button disabled={!products.length} onClick={()=>exportProducts('csv')} className="flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm disabled:opacity-50"><Download size={16}/>تنزيل الكتالوج CSV</button><button disabled={!products.length} onClick={()=>exportProducts('xlsx')} className="flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm disabled:opacity-50"><Download size={16}/>تنزيل الكتالوج Excel</button><button onClick={downloadTemplate} className="flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm"><Download size={16}/>تنزيل قالب فارغ</button></div>
    {message&&<p className="mb-3 text-sm">{message}</p>}
    {errors.length>0&&<div className="mb-4 rounded-xl bg-rose-50 p-4 text-sm text-rose-700"><h2 className="mb-2 font-bold">أخطاء التحقق ({errors.length})</h2>{errors.map((error,i)=><p key={i}>• {error}</p>)}</div>}
    {rows.length>0&&<><div className="mb-3 text-sm font-bold text-gray-700">ستُحذف بيانات المنتجات الحالية ({products.length} منتجاً) وتُضاف بيانات الملف ({rows.length} منتجاً)، دون المساس بالطلبات والعملاء وباقي بيانات النظام.</div><div className="max-h-96 overflow-auto rounded-xl border"><table className="w-full min-w-[700px] text-right text-xs"><thead className="sticky top-0 bg-gray-100"><tr>{['SKU','الاسم','التصنيف','المخزون','سعر القطعة','سعر المستهلك'].map(x=><th key={x} className="p-3">{x}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={`${r.id}-${i}`} className="border-t"><td className="p-3">{r.sku}</td><td className="p-3">{r.name}</td><td className="p-3">{r.category}</td><td className="p-3">{r.stock??'غير محدد'}</td><td className="p-3">{r.prices.list}</td><td className="p-3">{r.consumerPrice}</td></tr>)}</tbody></table></div><button disabled={errors.length>0||isSaving} onClick={importRows} className="mt-4 rounded-xl bg-primary px-5 py-3 font-bold text-white disabled:opacity-50">{isSaving?'جارٍ تحديث الكتالوج...':`استبدال الكتالوج (${rows.length} منتج)`}</button></>}
  </div></>
}

function CategoriesAdmin({categories,onSave}) {
  const [value,setValue]=useState('')
  const [isSaving,setIsSaving]=useState(false)
  const persist=async(next)=>{setIsSaving(true);try{await onSave(next);toast.success('تم حفظ التصنيفات');return true}catch(error){console.error(error);toast.error(error.response?.data?.message||'تعذر حفظ التصنيفات.');return false}finally{setIsSaving(false)}}
  return <><h1 className="mb-5 text-2xl font-extrabold">التصنيفات</h1><form onSubmit={async e=>{e.preventDefault();if(!value.trim()||categories.includes(value.trim()))return toast.error('التصنيف موجود أو الاسم فارغ');if(await persist([...categories,value.trim()]))setValue('')}} className="mb-5 flex max-w-lg gap-2"><input value={value} onChange={e=>setValue(e.target.value)} placeholder="اسم التصنيف" className="min-w-0 flex-1 rounded-xl border bg-white px-3"/><button disabled={isSaving} className="rounded-xl bg-primary px-4 font-bold text-white disabled:opacity-50">إضافة</button></form><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{categories.map(category=><div key={category} className="flex items-center justify-between rounded-xl bg-white p-4 shadow-soft"><span>{category}</span><button disabled={isSaving} onClick={()=>persist(categories.filter(c=>c!==category))} className="text-rose-500 disabled:opacity-50" aria-label="حذف التصنيف"><Trash2 size={17}/></button></div>)}</div></>
}

function OrdersAdmin({orders,onUpdate}) {
  const [searchParams,setSearchParams]=useSearchParams()
  const filter=searchParams.get('filter')
  const visibleOrders=filter==='follow-up'?orders.filter(order=>!['delivered','cancelled'].includes(order.status)):orders
  const update=async(id,status)=>{
    const order=orders.find(item=>item.id===id)
    const confirmedAt=status==='confirmed'?(order?.confirmedAt||new Date().toISOString().slice(0,10)):order?.confirmedAt
    const invoiceNumber=status==='confirmed'?(order?.invoiceNumber||`INV-${id}`):order?.invoiceNumber
    try{
      await onUpdate(id,status,{confirmedAt,invoiceNumber})
      if(!hasRemoteApi)recordAudit({entity:order?.id||id,field:'حالة الطلب',oldValue:orderNames[order?.status]||order?.status,newValue:orderNames[status]})
      toast.success(status==='confirmed'?'تم تأكيد الطلب وإنشاء الفاتورة':'تم تحديث حالة الطلب')
    }catch(error){
      console.error('Unable to update order:',error)
      toast.error(error.response?.data?.message||'تعذر تحديث حالة الطلب.')
    }
  }
  return <><div className="mb-5 flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-extrabold">{filter==='follow-up'?'طلبات تحتاج متابعة':'إدارة الطلبات'}</h1>{filter&&<button onClick={()=>setSearchParams({})} className="rounded-lg border bg-white px-3 py-2 text-sm">عرض كل الطلبات</button>}</div><p className="mb-3 text-sm text-gray-500">عدد الطلبات: {visibleOrders.length}</p><div className="overflow-x-auto rounded-2xl bg-white shadow-soft"><table className="w-full min-w-[750px] text-right text-sm"><thead className="bg-gray-50"><tr>{['رقم الطلب','العميل','التاريخ','الإجمالي','الحالة'].map(x=><th className="p-4" key={x}>{x}</th>)}</tr></thead><tbody>{visibleOrders.map(o=><tr key={o.id} className="border-t"><td className="p-4 font-bold">{o.id}</td><td className="p-4">{o.clientName}</td><td className="p-4">{o.createdAt}</td><td className="p-4">{formatCurrency(o.total)}</td><td className="p-4"><select value={o.status} onChange={e=>update(o.id,e.target.value)} className="rounded-lg border p-2">{Object.entries(orderNames).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></td></tr>)}</tbody></table></div></>
}

function PricingAdmin({products,onSave}) {
  const [tier,setTier]=useState(TIERS[0].id)
  const [factor,setFactor]=useState(1)
  const [isSaving,setIsSaving]=useState(false)
  const {addNotification}=useNotifications()
  const bulk=async()=>{setIsSaving(true);try{const next=products.map(p=>({...p,prices:{...p.prices,[tier]:Math.round(Number(p.prices.list)*Number(factor)*100)/100}}));await onSave(next);await addNotification('تم تحديث أسعار المنتجات',{audience:'clients'});toast.success('تم تحديث الأسعار')}catch(error){console.error(error);toast.error(error.response?.data?.message||'تعذر تحديث الأسعار.')}finally{setIsSaving(false)}}
  return <><h1 className="mb-5 text-2xl font-extrabold">تعديل الأسعار بالجملة</h1><div className={`${card} max-w-xl`}><p className="mb-4 text-sm text-gray-500">حدد الشريحة ومعامل السعر. سيتم حفظ التعديلات وتسجيلها في سجل المراجعة.</p><label className="mb-4 block text-sm font-bold">الشريحة<select value={tier} onChange={e=>setTier(e.target.value)} className="mt-2 w-full rounded-xl border p-3">{TIERS.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label><label className="mb-5 block text-sm font-bold">معامل سعر القائمة<input type="number" step="0.01" min="0" value={factor} onChange={e=>setFactor(e.target.value)} className="mt-2 w-full rounded-xl border p-3"/></label><button disabled={isSaving||!products.length} onClick={bulk} className="rounded-xl bg-primary px-5 py-3 font-bold text-white disabled:opacity-50">{isSaving?'جارٍ تحديث الأسعار...':`تحديث أسعار ${products.length} منتجاً`}</button></div></>
}

function AuditAdmin({logs=[]}) {
  return <><h1 className="mb-5 text-2xl font-extrabold">سجل التعديلات</h1>{logs.length?<div className="overflow-x-auto rounded-2xl bg-white shadow-soft"><table className="w-full min-w-[650px] text-right text-sm"><thead className="bg-gray-50"><tr>{['التاريخ','المستخدم','العنصر','الحقل','القيمة القديمة','القيمة الجديدة'].map(x=><th key={x} className="p-3">{x}</th>)}</tr></thead><tbody>{logs.map(log=><tr key={log.id} className="border-t"><td className="p-3">{new Date(log.date).toLocaleString('ar-EG')}</td><td className="p-3">{log.actor}</td><td className="p-3">{log.entity}</td><td className="p-3">{log.field}</td><td className="p-3">{log.oldValue}</td><td className="p-3">{log.newValue}</td></tr>)}</tbody></table></div>:<p className={`${card} text-gray-500`}>لا توجد تعديلات مسجلة بعد.</p>}</>
}

function NotificationsAdmin() {
  const {notifications,markRead}=useNotifications()
  return <><div className="mb-5 flex items-center justify-between"><h1 className="text-2xl font-extrabold">إدارة الإشعارات</h1><button onClick={()=>markRead().catch(error=>{console.error(error);toast.error('تعذر تحديث الإشعارات.')})} className="rounded-lg border px-3 py-2 text-sm">تحديد الكل كمقروء</button></div>{notifications.length?notifications.map(n=><div key={n.id} className={`${card} mb-3 flex justify-between`}><span>{n.message}</span><time className="text-xs text-gray-400">{new Date(n.createdAt).toLocaleDateString('ar-EG')}</time></div>):<div className={card}><p className="text-gray-500">لا توجد إشعارات حالياً.</p></div>}</>
}

export default function AdminPage() {
  const location=useLocation()
  const {users:localUsers,user,updateClient}=useAuth()
  const queryClient=useQueryClient()
  const productsKey=productQueryKey(user)
  const productsQuery=useQuery({queryKey:productsKey,queryFn:mockApi.products,refetchInterval:hasRemoteApi?30_000:false})
  const clientsQuery=useQuery({queryKey:['clients'],queryFn:mockApi.clients,enabled:hasRemoteApi})
  const categoriesQuery=useQuery({queryKey:['categories'],queryFn:mockApi.categories})
  const ordersQuery=useQuery({
    queryKey:['orders','admin'],
    queryFn:async()=>hasRemoteApi?(await api.get('/admin/orders')).data:getStored('hm_orders',mockOrders),
    enabled:hasRemoteApi,
  })
  const auditQuery=useQuery({
    queryKey:['audit'],
    queryFn:async()=>hasRemoteApi?(await api.get('/admin/audit')).data:getStored('hm_audit',[]),
    enabled:hasRemoteApi,
  })
  useEffect(()=>{
    const refreshAudit=()=>queryClient.invalidateQueries({queryKey:['audit']})
    window.addEventListener('hm-audit-updated',refreshAudit)
    return ()=>window.removeEventListener('hm-audit-updated',refreshAudit)
  },[queryClient])
  const seedProducts=productsQuery.data||[]
  const remoteUsers=clientsQuery.data
  const remoteCategories=categoriesQuery.data
  const users=hasRemoteApi?(remoteUsers||[]):localUsers
  const products=hasRemoteApi?seedProducts:getStored('hm_products',seedProducts)
  const [localOrders,setLocalOrders]=useState(()=>getStored('hm_orders',mockOrders))
  const orders=hasRemoteApi?(ordersQuery.data||[]):localOrders
  const updateOrder=async(id,status,{confirmedAt,invoiceNumber})=>{
    if(hasRemoteApi){
      await api.patch(`/admin/orders/${encodeURIComponent(id)}`,{status})
      await queryClient.invalidateQueries({queryKey:['orders','admin']})
      return
    }
    const next=orders.map(item=>item.id===id?{...item,status,...(confirmedAt?{confirmedAt}:{}),...(invoiceNumber?{invoiceNumber}:{})}:item)
    setLocalOrders(next)
    localStorage.setItem('hm_orders',JSON.stringify(next))
    return next.find(item=>item.id===id)
  }
  const syncWooProducts=async()=>{
    const {data}=await api.post('/admin/woocommerce/sync-products')
    await Promise.all([
      queryClient.invalidateQueries({queryKey:productsKey}),
      queryClient.invalidateQueries({queryKey:['categories']}),
    ])
    return data
  }
  const saveProducts=async(next,nextCategories)=>{
    const previous=products
    const normalizedNext = next.map((product) => normalizeProductImageState({ ...product, images: normalizeImageList(product.images || product.image || '') }))
    const oldById=new Map(previous.map(product=>[product.id,product]))
    const nextById=new Map(normalizedNext.map(product=>[product.id,product]))
    let categories=nextCategories
    if(!categories&&hasRemoteApi){
      categories=remoteCategories||queryClient.getQueryData(['categories'])
      if(!categories)categories=await queryClient.fetchQuery({queryKey:['categories'],queryFn:mockApi.categories})
    }
    if(!categories)categories=getStored('hm_categories',CATEGORIES.filter(category=>category!=='جميع المنتجات'))
    categories=[...new Set([...categories,...normalizedNext.flatMap(product=>Array.isArray(product.categories)?product.categories:[product.category]).filter(Boolean)])]
    storeExcludedProducts(normalizedNext)
    if(hasRemoteApi)await api.put('/products/replace',{products:normalizedNext,categories})
    else {
      localStorage.setItem('hm_products',JSON.stringify(normalizedNext))
      localStorage.setItem('hm_categories',JSON.stringify(categories))
    }
    if(nextCategories){
      recordAudit({entity:'كتالوج المنتجات',field:'استبدال كامل',oldValue:`${previous.length} منتج`,newValue:`${next.length} منتج`})
    }else{
      for(const product of next){
        const old=oldById.get(product.id)
        if(!old){recordAudit({entity:product.name,field:'المنتج',oldValue:'—',newValue:'إضافة منتج'});continue}
        for(const [field,label] of [['name','اسم المنتج'],['category','التصنيف'],['stock','المخزون'],['consumerPrice','سعر المستهلك'],['showInOffers','عرض مميز'],['promotePopular','إبراز الأكثر رواجاً']]){
          if(old[field]!==product[field])recordAudit({entity:product.name,field:label,oldValue:String(old[field]??''),newValue:String(product[field]??'')})
        }
        if(JSON.stringify(normalizeImageList(old.images))!==JSON.stringify(normalizeImageList(product.images))){
          recordAudit({entity:product.name,field:'صور المنتج',oldValue:`${normalizeImageList(old.images).length} صورة`,newValue:`${normalizeImageList(product.images).length} صورة`})
        }
        for(const tier of TIERS){
          if(old.prices[tier.id]!==product.prices[tier.id]){
            recordAudit({entity:product.name,field:`سعر البيع - ${tier.label}`,oldValue:formatCurrency(old.prices[tier.id]),newValue:formatCurrency(product.prices[tier.id])})
          }
        }
      }
      for(const product of previous){if(!nextById.has(product.id))recordAudit({entity:product.name,field:'المنتج',oldValue:'موجود',newValue:'حذف منتج'})}
    }
    queryClient.setQueryData(productsKey,next)
    queryClient.setQueryData(['categories'],categories)
    window.dispatchEvent(new Event('hm-products-updated'))
  }
  const saveProductImages=async(id,images)=>{
    const current=queryClient.getQueryData(productsKey)||products
    const updatedImages=normalizeImageList(images)
    if(hasRemoteApi)await api.patch(`/products/${encodeURIComponent(id)}/images`,{images:updatedImages})
    const next=current.map(product=>product.id===id?{...product,images:updatedImages}:product)
    if(!hasRemoteApi){
      localStorage.setItem('hm_products',JSON.stringify(next))
    }
    storeExcludedProducts(next)
    queryClient.setQueryData(productsKey,next)
    window.dispatchEvent(new Event('hm-products-updated'))
  }
  const restoreShopifyProductImages=async()=>{
    const {data}=await api.post('/admin/products/restore-images')
    await queryClient.invalidateQueries({queryKey:productsKey})
    return data
  }
  const saveCategories=async(categories)=>{
    if(hasRemoteApi)await api.put('/categories',{categories})
    else localStorage.setItem('hm_categories',JSON.stringify(categories))
    queryClient.setQueryData(['categories'],categories)
    window.dispatchEvent(new Event('hm-products-updated'))
  }
  const updateClientAndRefresh=async(id,updates)=>{
    const result=await updateClient(id,updates)
    await queryClient.invalidateQueries({queryKey:['clients']})
    return result
  }
  const path=location.pathname.replace('/admin','')||'/'
  const dataError=path==='/users'?clientsQuery.error:(path==='/categories'?categoriesQuery.error:(['/products','/import','/pricing','/'].includes(path)?productsQuery.error:null))
  if(hasRemoteApi&&dataError)return <div role="alert" className={`${card} text-rose-700`}>{dataError.response?.data?.message||'تعذر تحميل بيانات الخادم. تحقق من الاتصال ثم أعد المحاولة.'}</div>
  if(hasRemoteApi&&path==='/users'&&clientsQuery.isLoading)return <div className={card}>جارٍ تحميل حسابات العملاء...</div>
  if(hasRemoteApi&&['/products','/import','/pricing','/'].includes(path)&&productsQuery.isLoading)return <div className={card}>جارٍ تحميل كتالوج المنتجات...</div>
  if(path==='/users')return <UsersAdmin users={users} updateClient={updateClientAndRefresh}/>
  if(path==='/products')return <ProductsAdmin products={products} onSave={saveProducts} onSaveImages={saveProductImages} onSyncWoo={syncWooProducts}/>
  if(path==='/categories')return <CategoriesAdmin categories={hasRemoteApi?(remoteCategories||[]):getStored('hm_categories',CATEGORIES.filter(category=>category!=='جميع المنتجات'))} onSave={saveCategories}/>
  if(path==='/import')return <ImportAdmin products={products} onSave={saveProducts}/>
  if(path==='/orders'){
    if(hasRemoteApi&&ordersQuery.isLoading)return <div className={card}>جارٍ تحميل الطلبات...</div>
    if(hasRemoteApi&&ordersQuery.error)return <div role="alert" className={`${card} text-rose-700`}>{ordersQuery.error.response?.data?.message||'تعذر تحميل الطلبات.'}</div>
    return <OrdersAdmin orders={orders} onUpdate={updateOrder}/>
  }
  if(path==='/pricing')return <PricingAdmin products={products} onSave={saveProducts}/>
  if(path==='/audit'){
    if(hasRemoteApi&&auditQuery.isLoading)return <div className={card}>جارٍ تحميل سجل التعديلات...</div>
    if(hasRemoteApi&&auditQuery.error)return <div role="alert" className={`${card} text-rose-700`}>{auditQuery.error.response?.data?.message||'تعذر تحميل سجل التعديلات.'}</div>
    return <AuditAdmin logs={hasRemoteApi?(auditQuery.data||[]):getStored('hm_audit',[])}/>
  }
  if(path==='/notifications')return <NotificationsAdmin/>
  if(path==='/excluded-products')return <ExcludedProductsAdmin products={products} onSave={saveProducts} onSaveImages={saveProductImages} onRestoreImages={restoreShopifyProductImages}/>
  return <Dashboard users={users} products={products} orders={orders}/>
}

function ExcludedProductsAdmin({ products, onSave, onSaveImages, onRestoreImages }) {
  const excluded = getExcludedProducts(products)
  const [draft, setDraft] = useState(null)
  const [isSaving, setIsSaving] = useState(false)
  const [isRestoringImages, setIsRestoringImages] = useState(false)
  const restoreImages = async () => {
    setIsRestoringImages(true)
    try {
      const result = await onRestoreImages()
      toast.success(`وجد المتجر صوراً لـ ${result.productsInShopifySitemap} منتجاً. تم تحديث ${result.restored} صورة وإزالة ${result.clearedBroken} مرجعاً قديماً مكسوراً.`)
    } catch (error) {
      console.error('Unable to restore Shopify product images:', error)
      toast.error(error.response?.data?.message || 'تعذر تحديث صور المنتجات.')
    } finally {
      setIsRestoringImages(false)
    }
  }
  const saveProduct = async (product) => {
    if (!product.name.trim()) {
      toast.error('اسم المنتج مطلوب')
      return
    }
    setIsSaving(true)
    try {
      const updatedProduct = normalizeProductImageState({
        ...product,
        images: normalizeImageList(product.images || product.image || ''),
        image: undefined,
      })
      await onSave(products.map((item) => item.id === product.id ? updatedProduct : item))
      setDraft(null)
      toast.success('تم حفظ المنتج')
    } catch (error) {
      console.error('Unable to save excluded product:', error)
      toast.error(error.response?.data?.message || 'تعذر حفظ المنتج. حاول مرة أخرى.')
    } finally {
      setIsSaving(false)
    }
  }
  const addImageToProduct = async (product, file) => {
    if (!file) return
    setIsSaving(true)
    try {
      const image = await readProductImage(file)
      const updatedProduct = { ...product, images: [image, ...normalizeImageList(product.images)] }
      await onSaveImages(product.id, updatedProduct.images)
      toast.success('تمت إضافة الصورة وحفظ المنتج')
    } catch (error) {
      console.error('Unable to add image to excluded product:', error)
      toast.error(error.response?.data?.message || error.message || 'تعذرت إضافة الصورة. حاول مرة أخرى.')
    } finally {
      setIsSaving(false)
    }
  }
  return <><div className="mb-5 flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-extrabold">الأصناف المستثناة <span className="text-base font-semibold text-gray-500">({excluded.length} منتج بدون صورة)</span></h1><button type="button" disabled={isRestoringImages} onClick={restoreImages} className="flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50"><RefreshCw size={16} className={isRestoringImages?'animate-spin':''}/>{isRestoringImages?'جارٍ تحديث صور المتجر...':'استعادة صور المنتجات'}</button></div>
    {draft&&<ProductForm product={draft} onChange={setDraft} onCancel={()=>setDraft(null)} onSave={saveProduct} onSaveImages={onSaveImages} canSaveImages isSaving={isSaving}/>}
    {!excluded.length?<div className={`${card} py-16 text-center`}><Package className="mx-auto mb-3 text-gray-300" size={40}/><p className="font-bold">لا توجد أصناف مستثناة</p><p className="mt-2 text-sm text-gray-500">ستظهر هنا المنتجات التي لا تتوفر لها صورة.</p></div>:<><p className="mb-3 text-sm text-gray-500">اضغط على اسم المنتج لتعديله، أو أضف صورة مباشرة من القائمة.</p>
    <div className="overflow-x-auto rounded-2xl bg-white shadow-soft"><table className="w-full min-w-[700px] text-right text-sm"><thead className="bg-gray-50"><tr>{['المنتج','SKU','التصنيف','إجراء'].map(header=><th key={header} className="p-3">{header}</th>)}</tr></thead><tbody>{excluded.map((product) => {
      const fullProduct = products.find((item) => item.id === product.id)
      return <tr key={product.id} className="border-t">
        <td className="p-3 font-semibold"><button type="button" onClick={()=>setDraft({...fullProduct,images:normalizeImageList(fullProduct.images)})} className="text-right text-primary-dark hover:underline">{product.name}</button></td>
        <td className="p-3">{product.sku}</td><td className="p-3">{product.category}</td>
        <td className="p-3"><div className="flex flex-wrap gap-2">
          <button type="button" disabled={isSaving} onClick={()=>setDraft({...fullProduct,images:normalizeImageList(fullProduct.images)})} className="flex items-center gap-1 rounded-lg border px-3 py-1.5 text-sm font-bold disabled:opacity-50"><Pencil size={14}/>تعديل الصنف</button>
          <label className={`flex cursor-pointer items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-sm font-bold text-white ${isSaving?'pointer-events-none opacity-50':''}`}><ImagePlus size={15}/>{isSaving?'جارٍ الحفظ...':'إضافة صورة'}<input type="file" accept="image/*" className="hidden" disabled={isSaving} onChange={(event)=>{const file=event.target.files?.[0];event.target.value='';void addImageToProduct(fullProduct,file)}}/></label>
        </div></td>
      </tr>
    })}</tbody></table></div></>}
  </>
}
