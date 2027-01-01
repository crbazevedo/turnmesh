// Host-only. The vault owns the private input UI and key material. A successful
// operation means "check access next", never "verified" or "grant permission".
export async function vaultChoice(target, operation, decision, vault, now = Date.now()) {
  const skip = { next: 'skip-credentials' }
  try {
    const { account, reference } = target
    if (![account, reference].every(v => typeof v === 'string' && v.trim()) ||
        !['read', 'save'].includes(operation) || decision?.operation !== operation ||
        decision.account !== account || decision.reference !== reference ||
        decision.consent !== true || !Number.isSafeInteger(now) ||
        !Number.isSafeInteger(decision.expires) || decision.expires <= now) return skip
    const method = operation === 'read' ? 'check' : 'promptAndSave'
    return await vault[method]({ account, reference }) === true ? { next: 'check-access' } : skip
  } catch {
    return skip
  }
}
