import { readFileSync } from 'node:fs'
import ts from 'typescript'

// Execute selected production script declarations without mounting Element Plus.
export const panelDeclarations = (url, names) => {
  const source = readFileSync(url, 'utf8')
  const script = source.includes('<script setup lang="ts">')
    ? source.split('<script setup lang="ts">')[1].split('</script>')[0]
    : source
  const ast = ts.createSourceFile('panel.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const declarations = []
  const visit = node => {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) {
      declarations.push(node)
    } else if (ts.isVariableStatement(node) && node.declarationList.declarations.some(
      declaration => ts.isIdentifier(declaration.name) && names.includes(declaration.name.text),
    )) {
      declarations.push(node)
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  if (declarations.length !== names.length) throw new Error(`Missing production declaration: ${names.join(', ')}`)
  return ts.transpileModule(declarations.map(node => node.getFullText(ast)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
}
