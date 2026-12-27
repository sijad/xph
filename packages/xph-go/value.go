package xph

import (
	"math"
	"math/big"
	"reflect"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// Data is a dynamic value with JSON's shapes: nil, bool, float64, string, []Data and
// Map[Data]. It keeps NaN, ±Inf and key order, as PHP and JavaScript do. Generated code uses
// it for `any`/`unknown` and wherever a value's static type is erased: spreads, `class:list`,
// style objects and slot arguments.
type Data = any

// Scalar is a value of a mixed scalar union, such as `string | number`: a string, float64 or
// bool.
type Scalar interface{}

// Null is JavaScript `null` as a value, the Go type of a contract that is only `null`.
type Null struct{}

// Undefined is JavaScript `undefined` in an expression.
type Undefined struct{}

// Date is JavaScript's Date: a time.Time, with JavaScript's milliseconds once an island has it.
type Date = time.Time

// Pair is one entry of a Map.
type Pair[V any] struct {
	Key   string
	Value V
}

// Map is a dictionary that keeps insertion order, as JavaScript objects and PHP arrays do:
// the Go type of `Record<string, T>` and index signatures. Lookups are linear, which suits
// the small dictionaries templates read.
type Map[V any] []Pair[V]

// Get returns the value of a key. Build maps with a literal:
//
//	xph.Map[float64]{{Key: "math", Value: 90}}
func (m Map[V]) Get(key string) (V, bool) {
	for _, pair := range m {
		if pair.Key == key {
			return pair.Value, true
		}
	}
	var zero V
	return zero, false
}

// Set replaces the value of a key, keeping its position, or appends it.
func (m *Map[V]) Set(key string, value V) {
	for i := range *m {
		if (*m)[i].Key == key {
			(*m)[i].Value = value
			return
		}
	}
	*m = append(*m, Pair[V]{key, value})
}

// Delete removes a key.
func (m *Map[V]) Delete(key string) {
	for i, pair := range *m {
		if pair.Key == key {
			*m = append((*m)[:i:i], (*m)[i+1:]...)
			return
		}
	}
}

// Keys returns the keys in order.
func (m Map[V]) Keys() []string {
	keys := make([]string, len(m))
	for i, pair := range m {
		keys[i] = pair.Key
	}
	return keys
}

// MarshalJSON writes the map as a JSON object in order.
func (m Map[V]) MarshalJSON() ([]byte, error) { return EncodeJSON(m) }

// UnmarshalJSON reads a JSON object, keeping key order.
func (m *Map[V]) UnmarshalJSON(data []byte) error { return DecodeJSON(data, m) }

func (Map[V]) xphMap() {}

type orderedMap interface{ xphMap() }

// Ptr returns a pointer to a value, for optional props: `Size: xph.Ptr(12.0)`.
func Ptr[T any](value T) *T { return &value }

// NaN returns JavaScript's NaN.
func NaN() float64 { return math.NaN() }

// Inf returns positive infinity for sign >= 0 and negative infinity otherwise.
func Inf(sign int) float64 { return math.Inf(sign) }

// NegZero returns -0.
func NegZero() float64 { return math.Copysign(0, -1) }

// kind is the JavaScript view of a value: what templates render, test or compare.
type kind uint8

const (
	kUndefined kind = iota
	kNull
	kBool
	kNum
	kStr
	kOther
)

type scalar struct {
	kind kind
	b    bool
	n    float64
	s    string
}

var (
	unionType     = reflect.TypeFor[interface{ XphUnion() string }]()
	enumType      = reflect.TypeFor[interface{ XphValues() []string }]()
	orderedType   = reflect.TypeFor[orderedMap]()
	nullType      = reflect.TypeFor[Null]()
	undefinedType = reflect.TypeFor[Undefined]()
	dateType      = reflect.TypeFor[Date]()
)

// view returns the JavaScript view of a value. A nil pointer is undefined, a nil Data is null.
func view(value any) scalar {
	switch v := value.(type) {
	case nil:
		return scalar{kind: kNull}
	case string:
		return scalar{kind: kStr, s: v}
	case float64:
		return scalar{kind: kNum, n: v}
	case bool:
		return scalar{kind: kBool, b: v}
	case HTML:
		return scalar{kind: kStr, s: string(v)}
	case *string:
		if v == nil {
			return scalar{}
		}
		return scalar{kind: kStr, s: *v}
	case *float64:
		if v == nil {
			return scalar{}
		}
		return scalar{kind: kNum, n: *v}
	case *bool:
		if v == nil {
			return scalar{}
		}
		return scalar{kind: kBool, b: *v}
	case Undefined:
		return scalar{}
	case Null:
		return scalar{kind: kNull}
	}
	return viewOf(reflect.ValueOf(value))
}

func viewOf(v reflect.Value) scalar {
	switch v.Kind() {
	case reflect.Invalid:
		return scalar{kind: kNull}
	case reflect.Pointer:
		if v.IsNil() {
			return scalar{}
		}
		return viewOf(v.Elem())
	case reflect.Interface:
		if v.IsNil() {
			return scalar{kind: kNull}
		}
		return viewOf(v.Elem())
	case reflect.String:
		return scalar{kind: kStr, s: v.String()}
	case reflect.Float32, reflect.Float64:
		return scalar{kind: kNum, n: v.Float()}
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return scalar{kind: kNum, n: float64(v.Int())}
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return scalar{kind: kNum, n: float64(v.Uint())}
	case reflect.Bool:
		return scalar{kind: kBool, b: v.Bool()}
	case reflect.Struct:
		switch {
		case v.Type() == nullType:
			return scalar{kind: kNull}
		case v.Type() == undefinedType:
			return scalar{}
		case v.Type().Implements(unionType):
			if payload, ok := variant(v); ok {
				return viewOf(payload)
			}
		}
	}
	return scalar{kind: kOther}
}

// variant returns the payload of a union struct's set variant.
func variant(v reflect.Value) (reflect.Value, bool) {
	for i := range v.NumField() {
		if field := v.Field(i); field.Kind() == reflect.Pointer && !field.IsNil() {
			return field.Elem(), true
		}
	}
	return reflect.Value{}, false
}

// Truthy is JavaScript truthiness.
func Truthy(value any) bool {
	switch v := value.(type) {
	case bool:
		return v
	case string:
		return v != ""
	case float64:
		return v != 0 && !math.IsNaN(v)
	}
	return view(value).truthy()
}

func (s scalar) truthy() bool {
	switch s.kind {
	case kUndefined, kNull:
		return false
	case kBool:
		return s.b
	case kNum:
		return s.n != 0 && !math.IsNaN(s.n)
	case kStr:
		return s.s != ""
	}
	return true
}

// Bool returns a boolean value; non-booleans use JavaScript truthiness.
func Bool(value any) bool { return Truthy(value) }

// Num is JavaScript `Number(value)` for the scalar values TypeScript allows in arithmetic.
func Num(value any) float64 {
	if v, ok := value.(float64); ok {
		return v
	}
	s := view(value)
	switch s.kind {
	case kNum:
		return s.n
	case kBool:
		if s.b {
			return 1
		}
		return 0
	case kNull:
		return 0
	case kStr:
		return stringNumber(s.s)
	}
	return math.NaN()
}

// isJSSpace is JavaScript WhiteSpace and LineTerminator: Unicode White_Space except U+0085
// (NEL), plus U+FEFF.
func isJSSpace(r rune) bool {
	return (unicode.Is(unicode.White_Space, r) && r != '\u0085') || r == '\ufeff'
}

// stringNumber is JavaScript StringToNumber: decimal literals, Infinity, and unsigned 0x, 0o
// and 0b integers, with surrounding whitespace ignored. Anything else is NaN.
func stringNumber(text string) float64 {
	value := strings.TrimFunc(text, isJSSpace)
	if value == "" {
		return 0
	}
	if len(value) > 2 && value[0] == '0' {
		radix := 0
		switch value[1] {
		case 'x', 'X':
			radix = 16
		case 'o', 'O':
			radix = 8
		case 'b', 'B':
			radix = 2
		}
		if radix != 0 {
			for _, c := range value[2:] {
				digit := strings.IndexRune("0123456789abcdef", unicode.ToLower(c))
				if digit < 0 || digit >= radix {
					return math.NaN()
				}
			}
			n, _ := new(big.Int).SetString(value[2:], radix)
			f, _ := new(big.Float).SetInt(n).Float64()
			return f
		}
	} else if len(value) == 2 && value[0] == '0' && strings.ContainsRune("xXoObB", rune(value[1])) {
		return math.NaN()
	}
	unsigned := strings.TrimLeft(value[:1], "+-") + value[1:]
	if unsigned == "Infinity" {
		if value[0] == '-' {
			return math.Inf(-1)
		}
		return math.Inf(1)
	}
	// StrDecimalLiteral: digits with an optional fraction, then an optional exponent.
	i, mantissa := 0, 0
	for i < len(unsigned) && unsigned[i] >= '0' && unsigned[i] <= '9' {
		i++
		mantissa++
	}
	if i < len(unsigned) && unsigned[i] == '.' {
		i++
		for i < len(unsigned) && unsigned[i] >= '0' && unsigned[i] <= '9' {
			i++
			mantissa++
		}
	}
	if mantissa == 0 {
		return math.NaN()
	}
	if i < len(unsigned) && (unsigned[i] == 'e' || unsigned[i] == 'E') {
		i++
		if i < len(unsigned) && (unsigned[i] == '+' || unsigned[i] == '-') {
			i++
		}
		start := i
		for i < len(unsigned) && unsigned[i] >= '0' && unsigned[i] <= '9' {
			i++
		}
		if i == start {
			return math.NaN()
		}
	}
	if i != len(unsigned) {
		return math.NaN()
	}
	n, err := strconv.ParseFloat(value, 64)
	if err != nil && !strings.Contains(err.Error(), "range") {
		return math.NaN()
	}
	return n
}

// Pow is JavaScript `**`: NaN when the exponent is NaN, or when the base is ±1 and the
// exponent is infinite, where math.Pow gives 1.
func Pow(base, exponent float64) float64 {
	if math.IsNaN(exponent) || (math.Abs(base) == 1 && math.IsInf(exponent, 0)) {
		return math.NaN()
	}
	return math.Pow(base, exponent)
}

// String is JavaScript `String(value)`.
func String(value any) string {
	if v, ok := value.(string); ok {
		return v
	}
	s := view(value)
	switch s.kind {
	case kStr:
		return s.s
	case kNum:
		return NumberText(s.n)
	case kBool:
		return strconv.FormatBool(s.b)
	case kUndefined:
		return "undefined"
	case kNull:
		return "null"
	}
	return "[object Object]"
}

// Concat is `a + b` for two strings.
func Concat(a, b any) string { return String(a) + String(b) }

// StrictEqual is strict equality of scalar values. null and undefined are both "no value" in
// Go, so they compare equal to each other.
func StrictEqual(a, b any) bool {
	x, y := view(a), view(b)
	switch {
	case x.kind == kNum && y.kind == kNum:
		return x.n == y.n
	case x.kind == kStr && y.kind == kStr:
		return x.s == y.s
	case x.kind == kBool && y.kind == kBool:
		return x.b == y.b
	case (x.kind == kUndefined || x.kind == kNull) && (y.kind == kUndefined || y.kind == kNull):
		return true
	}
	return false
}

// ScalarOf returns an owned scalar of a defined value; nil for null and undefined.
func ScalarOf(value any) Scalar {
	s := view(value)
	switch s.kind {
	case kBool:
		return s.b
	case kNum:
		return s.n
	case kStr:
		return s.s
	}
	return nil
}

// DefinedScalar is ScalarOf for a value TypeScript proved defined.
func DefinedScalar(value any) Scalar {
	s := ScalarOf(value)
	if s == nil {
		Fail("Expected a defined scalar value")
	}
	return s
}

// Narrow returns the value of an optional that TypeScript narrowed to be present, such as
// props.User inside `props.user && props.user.name`.
func Narrow[T any](value *T) T {
	if value == nil {
		Fail("A value narrowed by TypeScript was missing")
	}
	return *value
}

// index converts a number to an array index: false for fractions, negatives and non-finite
// values.
func index(position float64) (int, bool) {
	if math.IsInf(position, 0) || math.IsNaN(position) || position < 0 || position != math.Trunc(position) || position > math.MaxInt32 {
		return 0, false
	}
	return int(position), true
}

// At is `array[index]`.
func At[T any](items []T, position float64) *T {
	i, ok := index(position)
	if !ok || i >= len(items) {
		return nil
	}
	item := items[i]
	return &item
}

// Len is `array.length`.
func Len[T any](items []T) float64 { return float64(len(items)) }

// Key converts a dictionary key as JavaScript converts property keys to strings.
func Key(value any) string { return String(value) }

// Get is `record[key]` for a dictionary.
func Get[T any](m Map[T], key string) *T {
	if value, ok := m.Get(key); ok {
		return &value
	}
	return nil
}

// DataAt is `value[key]` on an `any`/`unknown` value: an array index or an object key;
// anything else is nil, which templates treat like undefined.
func DataAt(value Data, key any) Data {
	switch v := value.(type) {
	case []Data:
		if s := view(key); s.kind == kNum {
			if i, ok := index(s.n); ok && i < len(v) {
				return v[i]
			}
		}
	case Map[Data]:
		if found, ok := v.Get(Key(key)); ok {
			return found
		}
	}
	return nil
}

// Cast converts between two representations of the same data, such as a parent's prop value
// into the type a child component declares for it.
func Cast[T any](value any) T {
	var out T
	if err := FromData(ToData(value), &out); err != nil {
		Fail("Invalid value: " + err.Error())
	}
	return out
}

// Lookup is `object[key]` for a dynamic key of an object with both properties and an index
// signature: declared properties and extra keys are both found.
func Lookup[T any](value any, key string) *T {
	m, ok := ToData(value).(Map[Data])
	if !ok {
		return nil
	}
	found, ok := m.Get(key)
	if !ok || found == nil {
		return nil
	}
	var out T
	if err := FromData(found, &out); err != nil {
		Fail("Invalid value of " + key + ": " + err.Error())
	}
	return &out
}

// Arg returns a positional slot callback argument.
func Arg[T any](args []Data, position int) T {
	var value Data
	if position < len(args) {
		value = args[position]
	}
	var out T
	if err := FromData(value, &out); err != nil {
		Fail("Invalid slot argument " + strconv.Itoa(position) + ": " + err.Error())
	}
	return out
}

// Args returns slot callback arguments from an array value.
func Args(value any) []Data {
	switch v := ToData(value).(type) {
	case []Data:
		return v
	case nil:
		return nil
	}
	Fail("Slot arguments must be an array")
	return nil
}
