const legacyPrefix = 'nour_'
const currentPrefix = 'hm_'

for (let index = 0; index < localStorage.length; index += 1) {
  const legacyKey = localStorage.key(index)
  if (!legacyKey?.startsWith(legacyPrefix)) continue

  const currentKey = `${currentPrefix}${legacyKey.slice(legacyPrefix.length)}`
  if (localStorage.getItem(currentKey) === null) {
    localStorage.setItem(currentKey, localStorage.getItem(legacyKey))
  }
  localStorage.removeItem(legacyKey)
  index -= 1
}
