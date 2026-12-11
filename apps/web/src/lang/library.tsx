import { createLibrary } from '@openuidev/react-lang'
import { CopyLocalAction, CopyTextAction, cmdvComponents } from './components'
import { customFunctions } from './functions'

export const cmdvLibrary = createLibrary({
  root: 'Stack',
  components: cmdvComponents,
  functions: customFunctions,
  actions: [CopyLocalAction, CopyTextAction],
  componentGroups: [
    { name: 'Layout', components: ['Bench', 'Stack', 'Tile'] },
    { name: 'Read', components: ['Text', 'Stat', 'Source', 'Table', 'Col', 'Bars', 'Swatches', 'Code', 'Photo'] },
    { name: 'Live', components: ['Clock', 'Timer', 'Meter'] },
    { name: 'Write', components: ['Checklist', 'Slider', 'Button'] },
    { name: 'Airlock', components: ['Secret'] },
  ],
})

export const cmdvJsonSchema = cmdvLibrary.toJSONSchema()
export const cmdvPromptSpec = cmdvLibrary.toSpec()
