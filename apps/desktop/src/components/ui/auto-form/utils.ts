import type { z } from 'zod'
import {
  arrayElement,
  defaultValueOf,
  enumValues,
  innerSchema,
  isOptionalField as schemaIsOptional,
  pipeKind,
  recordValue,
  schemaKind,
  unionOptions,
} from '@tipeline/schemas'
import type { Shape } from './interface'

// The form's schema: an object, or one wrapped to fill in a saved step's values
// (createValidation's withDefaults, a z.preprocess around it).
export type ZodObjectOrWrapped = z.ZodType<Record<string, any>, any>

/**
 * Beautify a camelCase string.
 * e.g. "myString" -> "My String"
 */
export function beautifyObjectName(string: string) {
  // Remove bracketed indices
  // if numbers only return the string
  let output = string.replace(/\[\d+\]/g, '').replace(/([A-Z])/g, ' $1')
  output = output.charAt(0).toUpperCase() + output.slice(1)
  return output
}

/**
 * Parse string and extract the index
 * @param string
 * @returns index or undefined
 */
export function getIndexIfArray(string: string) {
  const indexRegex = /\[(\d+)\]/
  // Match the index
  const match = string.match(indexRegex)
  // Extract the index (number)
  const index = match ? Number.parseInt(match[1]) : undefined
  return index
}

/**
 * Get the lowest level Zod type.
 * This will unpack optionals, defaults, preprocess and transform steps, and the
 * value-or-template unions from orTemplateString (whose first option is the field's type).
 */
export function getBaseSchema<ChildType = any>(schema: ChildType): ChildType | null {
  if (!schema)
    return null
  const inner = innerSchema(schema as any)
  if (inner)
    return getBaseSchema(inner as ChildType)
  if (schemaKind(schema as any) === 'ZodUnion')
    return getBaseSchema(unionOptions(schema as any)[0] as ChildType)
  return schema
}

/**
 * Get the type name of the lowest level Zod type (zod 3's names: ZodString, ZodArray…).
 * This will unpack optionals, refinements, etc.
 */
export function getBaseType(schema: z.ZodType | any): string {
  return schemaKind(getBaseSchema(schema))
}

/**
 * Search for a default in the Zod stack and return its value.
 */
export function getDefaultValueInZodStack(schema: z.ZodType | any): any {
  return defaultValueOf(schema)
}

export function getObjectFormSchema(schema: ZodObjectOrWrapped): z.ZodObject<any> {
  let current: any = schema
  while (pipeKind(current) === 'preprocess' || pipeKind(current) === 'transform')
    current = innerSchema(current)
  return current as z.ZodObject<any>
}

/** The choices of an enum field (after unwrapping), if it is one. */
export function enumOptions(baseItem: z.ZodType | null | undefined): string[] | undefined {
  return enumValues(baseItem)
}

/** Whether a field may be left out (optional or nullable; a step's any-value field counts as required). */
export function isOptionalField(item: z.ZodType): boolean {
  return schemaIsOptional(item)
}

/**
 * The fields of an object schema as AutoForm renders them: input type, default, choices and
 * whether it's required. `schema` is the unwrapped field at the top level of a form and the
 * field as declared inside a nested object (AutoFormFieldObject keeps the wrappers).
 */
export function fieldShapes(
  objectSchema: z.ZodObject<any>,
  { keepWrapped = false }: { keepWrapped?: boolean } = {},
): Record<string, Shape> {
  const shapes: Record<string, Shape> = {}
  const shape = objectSchema.shape as Record<string, z.ZodType>
  Object.keys(shape).forEach((name) => {
    const item = shape[name]
    const baseItem = getBaseSchema(item)
    shapes[name] = {
      type: getBaseType(item),
      default: getDefaultValueInZodStack(item),
      options: enumOptions(baseItem),
      required: !isOptionalField(item),
      schema: (keepWrapped ? item : baseItem) as any,
    }
  })
  return shapes
}

/** The element of a list field (a list, or a default around one), as AutoFormFieldArray renders each item. */
export function arrayItemShape(schema: any): { type: string, schema: any, options?: string[] } | undefined {
  if (!schema)
    return undefined
  const kind = schemaKind(schema)
  const element = kind === 'ZodArray'
    ? arrayElement(schema)
    : kind === 'ZodDefault'
      ? arrayElement(innerSchema(schema))
      : null
  return { type: getBaseType(element), schema: element, options: enumOptions(getBaseSchema(element)) }
}

/** What a record field's values are: numbers, anything (references keep their type), or text. */
export function recordValueKind(schema: any): 'number' | 'any' | 'text' {
  const kind = schemaKind(recordValue(schema))
  if (kind === 'ZodNumber')
    return 'number'
  if (['ZodAny', 'ZodUnknown'].includes(kind))
    return 'any'
  return 'text'
}

function isIndex(value: unknown): value is number {
  return Number(value) >= 0
}
/**
 * Constructs a path with dot paths for arrays to use brackets to be compatible with vee-validate path syntax
 */
export function normalizeFormPath(path: string): string {
  const pathArr = path.split('.')
  if (!pathArr.length)
    return ''

  let fullPath = String(pathArr[0])
  for (let i = 1; i < pathArr.length; i++) {
    if (isIndex(pathArr[i])) {
      fullPath += `[${pathArr[i]}]`
      continue
    }

    fullPath += `.${pathArr[i]}`
  }

  return fullPath
}

type NestedRecord = Record<string, unknown> | { [k: string]: NestedRecord }
/**
 * Checks if the path opted out of nested fields using `[fieldName]` syntax
 */
export function isNotNestedPath(path: string) {
  return /^\[.+\]$/.test(path)
}
function isObject(obj: unknown): obj is Record<string, unknown> {
  return obj !== null && !!obj && typeof obj === 'object' && !Array.isArray(obj)
}
function isContainerValue(value: unknown): value is Record<string, unknown> {
  return isObject(value) || Array.isArray(value)
}
function cleanupNonNestedPath(path: string) {
  if (isNotNestedPath(path))
    return path.replace(/\[|\]/g, '')

  return path
}

/**
 * Gets a nested property value from an object
 */
export function getFromPath<TValue = unknown>(object: NestedRecord | undefined, path: string): TValue | undefined
export function getFromPath<TValue = unknown, TFallback = TValue>(
  object: NestedRecord | undefined,
  path: string,
  fallback?: TFallback,
): TValue | TFallback
export function getFromPath<TValue = unknown, TFallback = TValue>(
  object: NestedRecord | undefined,
  path: string,
  fallback?: TFallback,
): TValue | TFallback | undefined {
  if (!object)
    return fallback

  if (isNotNestedPath(path))
    return object[cleanupNonNestedPath(path)] as TValue | undefined

  const resolvedValue = (path || '')
    .split(/\.|\[(\d+)\]/)
    .filter(Boolean)
    .reduce((acc, propKey) => {
      if (isContainerValue(acc) && propKey in acc)
        return acc[propKey]

      return fallback
    }, object as unknown)

  return resolvedValue as TValue | undefined
}

type Booleanish = boolean | 'true' | 'false'

export function booleanishToBoolean(value: Booleanish) {
  switch (value) {
    case 'true':
    case true:
      return true
    case 'false':
    case false:
      return false
  }
}

export function maybeBooleanishToBoolean(value?: Booleanish) {
  return value ? booleanishToBoolean(value) : undefined
}

/**
 * Whether a variable of `type` fits a field's `variableType` setting — one type, a list
 * of types, or none (any type fits).
 */
export function matchesVariableType(type: string, wanted?: string | string[]): boolean {
  if (!wanted || (Array.isArray(wanted) && wanted.length === 0)) return true
  return Array.isArray(wanted) ? wanted.includes(type) : type === wanted
}

/** What a text param's `{}` menu offers by default: values that read sensibly as text. */
export const TEXT_VARIABLE_TYPES = ['string', 'number', 'boolean', 'date']

/**
 * The variable types a param offers when its fieldConfig sets no `variableType`, from its
 * Zod type: text fields take text-like values, number fields take numbers. A value field
 * (`valueField`, or an any/unknown param) and the special pickers keep every type.
 */
export function defaultVariableType(
  shapeType: string | undefined,
  config?: { component?: unknown, variableType?: string | string[], valueField?: boolean },
): string | string[] | undefined {
  if (config?.variableType !== undefined || config?.valueField) return config?.variableType
  const component = config?.component
  if (shapeType === 'ZodString' && (!component || component === 'string' || component === 'textarea-variable'))
    return TEXT_VARIABLE_TYPES
  if (shapeType === 'ZodNumber' && (!component || component === 'number'))
    return 'number'
  return undefined
}
