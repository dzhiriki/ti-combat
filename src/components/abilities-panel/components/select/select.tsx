import { Select as NativeSelect } from '@/components/ui/select'

import {
  groupUnitOptions,
  labelUnitOptions,
  type SurfaceOption,
} from '../unit-option-presentation'

import styles from './select.module.css'

export type SelectOption = SurfaceOption

export interface SelectOptionGroup {
  group: string
  items: readonly SelectOption[]
}

interface SelectProps {
  items: readonly (SelectOption | SelectOptionGroup)[]
  value: string
  onChange: (value: string) => void
}

function presentOptions(items: SelectProps['items']): SelectProps['items'] {
  const hasSurfaces = items.some(
    item => !('group' in item) && item.surfaceId !== undefined,
  )
  if (!hasSurfaces) return items

  const flat = items.flatMap(item => ('group' in item ? item.items : [item]))
  // The closed select shows only the option text, not the optgroup label.
  return groupUnitOptions(labelUnitOptions(flat)).flatMap<
    SelectOption | SelectOptionGroup
  >(group =>
    group.label ? [{ group: group.label, items: group.items }] : group.items,
  )
}

function renderOption(item: SelectOption) {
  return (
    <option key={item.value} value={item.value}>
      {item.label}
    </option>
  )
}

export function Select({
  items,
  value,
  onChange,
}: SelectProps): React.ReactElement {
  return (
    <NativeSelect
      className={styles.trigger}
      value={value}
      onValueChange={onChange}
    >
      {presentOptions(items).map(item =>
        'group' in item ? (
          <optgroup key={item.group} label={item.group}>
            {item.items.map(renderOption)}
          </optgroup>
        ) : (
          renderOption(item)
        ),
      )}
    </NativeSelect>
  )
}
