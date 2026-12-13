const formerBrandNames = ['Hawwa Cosmetics', 'حواء كوزمتكس']
const formerBrandPatterns = [
  /\bHawwa\s+Cosmetics\b/gi,
  /\bHawwa\b/gi,
  /حواء\s*كوزمتكس/giu,
  /حواء/gu,
]

const replaceFormerBrandNames = (text) => text
  .replace(formerBrandPatterns[0], 'HM')
  .replace(formerBrandPatterns[1], 'HM')
  .replace(formerBrandPatterns[2], 'HM')
  .replace(formerBrandPatterns[3], 'HM')

export const createAssistantTextSanitizer = () => {
  let pending = ''

  const push = (chunk) => {
    pending += chunk
    const normalized = pending.toLocaleLowerCase()
    let heldLength = 0

    for (const brandName of formerBrandNames) {
      const candidate = brandName.toLocaleLowerCase()
      for (let length = 1; length < candidate.length; length += 1) {
        if (normalized.endsWith(candidate.slice(0, length))) {
          heldLength = Math.max(heldLength, length)
        }
      }
    }

    const safeLength = pending.length - heldLength
    const safeText = replaceFormerBrandNames(pending.slice(0, safeLength))
    pending = pending.slice(safeLength)
    return safeText
  }

  return {
    push,
    flush: () => {
      const remaining = replaceFormerBrandNames(pending)
      pending = ''
      return remaining
    },
  }
}
