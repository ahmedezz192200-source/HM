import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as XLSX from 'xlsx'

const projectRoot = fileURLToPath(new URL('../', import.meta.url))
const inputPath = process.argv[2]
const outputPath = resolve(process.argv[3] || resolve(projectRoot, 'data/products.json'))

if (!inputPath) {
  console.error('Usage: node scripts/csvToJson.js <products.csv> [output.json]')
  process.exitCode = 1
} else {
  try {
    const workbook = XLSX.read(await readFile(resolve(inputPath)), { type: 'buffer' })
    const sheet = workbook.Sheets[workbook.SheetNames[0]]
    if (!sheet) throw new Error('The input file does not contain a worksheet.')

    const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' })
    const productsBySku = new Map()
    let excluded = 0

    for (const row of rows) {
      const sku = String(row.SKU || '').trim()
      const title = String(row.Title || '').trim()
      const status = String(row.Status || '').trim().toUpperCase()
      const inventory = Number(String(row['Inventory Quantity'] ?? '').replaceAll(',', ''))
      if (!sku || !title) {
        excluded += 1
        continue
      }
      if (status !== 'ACTIVE' || !Number.isFinite(inventory) || inventory <= 0) {
        excluded += 1
        continue
      }

      const skuKey = sku.toLocaleLowerCase()
      const existing = productsBySku.get(skuKey)
      const imageValue = String(row.Images || row['Images (URLs)'] || row['Image Src'] || row['Image URL'] || '').trim()
      const image = imageValue.split(/[\s,|]+/).find((value) => /^https?:\/\//i.test(value)) || ''
      const price = Number.parseFloat(String(row['Price EGP'] ?? '').replaceAll(',', ''))
      const compareAtPriceValue = String(row['Compare At Price EGP'] ?? '').trim()
      const compareAtPrice = compareAtPriceValue
        ? Number.parseFloat(compareAtPriceValue.replaceAll(',', ''))
        : null
      const product = existing || {
        sku,
        title,
        productType: String(row['Product Type'] || '').trim(),
        tags: String(row.Tags || '').trim(),
        status,
        price: Number.isFinite(price) ? price : null,
        compareAtPrice: Number.isFinite(compareAtPrice) ? compareAtPrice : null,
        inventory,
        image,
      }

      if (existing) {
        product.inventory = Math.max(product.inventory, inventory)
        if (!product.image && image) product.image = image
      }
      productsBySku.set(skuKey, product)
    }

    const products = [...productsBySku.values()]
    if (!products.length) {
      throw new Error('No in-stock products were found. The output file was not changed.')
    }

    await mkdir(dirname(outputPath), { recursive: true })
    await writeFile(outputPath, `${JSON.stringify(products, null, 2)}\n`, 'utf8')
    console.info(`Wrote ${products.length} in-stock products to ${outputPath}; excluded ${excluded} rows.`)
  } catch (error) {
    console.error(`CSV conversion failed: ${error.message}`)
    process.exitCode = 1
  }
}
