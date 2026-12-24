package xph

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Conversions between generated types and Data. Rendering converts values through them
// wherever a type is erased (spreads, styles, slot arguments, casts between components), and
// generated MarshalJSON/UnmarshalJSON methods use them, so they define the JSON shape of
// every generated type. Errors use the same wording as the Rust runtime.

var (
	anyType    = reflect.TypeFor[any]()
	scalarType = reflect.TypeFor[Scalar]()
)

// field is a struct field as data: its JSON name, or the index-signature keys.
type field struct {
	index    int
	name     string
	optional bool
	extra    bool
}

var fieldCache sync.Map

func fieldsOf(t reflect.Type) []field {
	if cached, ok := fieldCache.Load(t); ok {
		return cached.([]field)
	}
	var fields []field
	for i := range t.NumField() {
		f := t.Field(i)
		if !f.IsExported() {
			continue
		}
		if f.Tag.Get("xph") == "extra" {
			fields = append(fields, field{index: i, extra: true})
			continue
		}
		tag := f.Tag.Get("json")
		if tag == "-" || f.Type.Kind() == reflect.Func {
			continue
		}
		name, options, _ := strings.Cut(tag, ",")
		if name == "" {
			name = f.Name
		}
		fields = append(fields, field{index: i, name: name, optional: strings.Contains(options, "omitempty")})
	}
	fieldCache.Store(t, fields)
	return fields
}

// ToData converts a value to Data. Structs become ordered maps keyed by their JSON names.
func ToData(value any) Data {
	switch v := value.(type) {
	case nil:
		return nil
	case string:
		return v
	case float64:
		return v
	case bool:
		return v
	case []Data:
		return v
	case Map[Data]:
		return v
	}
	return toData(reflect.ValueOf(value))
}

func toData(v reflect.Value) Data {
	switch v.Kind() {
	case reflect.Invalid:
		return nil
	case reflect.Pointer, reflect.Interface:
		if v.IsNil() {
			return nil
		}
		return toData(v.Elem())
	case reflect.String:
		return v.String()
	case reflect.Float32, reflect.Float64:
		return v.Float()
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return float64(v.Int())
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return float64(v.Uint())
	case reflect.Bool:
		return v.Bool()
	case reflect.Slice, reflect.Array:
		if v.Type().Implements(orderedType) {
			m := make(Map[Data], 0, v.Len())
			positions := make(map[string]int, v.Len())
			for i := range v.Len() {
				pair := v.Index(i)
				key, value := pair.Field(0).String(), toData(pair.Field(1))
				if at, ok := positions[key]; ok {
					m[at].Value = value
					continue
				}
				positions[key] = len(m)
				m = append(m, Pair[Data]{key, value})
			}
			return m
		}
		if v.Kind() == reflect.Slice && v.IsNil() {
			return []Data{}
		}
		list := make([]Data, v.Len())
		for i := range list {
			list[i] = toData(v.Index(i))
		}
		return list
	case reflect.Map:
		keys := make([]string, 0, v.Len())
		values := map[string]reflect.Value{}
		for it := v.MapRange(); it.Next(); {
			key := fmt.Sprint(it.Key().Interface())
			keys = append(keys, key)
			values[key] = it.Value()
		}
		sort.Strings(keys)
		m := make(Map[Data], 0, len(keys))
		for _, key := range keys {
			m = append(m, Pair[Data]{key, toData(values[key])})
		}
		return m
	case reflect.Struct:
		t := v.Type()
		switch {
		case t == nullType || t == undefinedType:
			return nil
		case t == dateType:
			return dateText(v.Interface().(Date))
		case t.Implements(unionType):
			payload, ok := variant(v)
			if !ok {
				return nil
			}
			tag := v.Interface().(interface{ XphUnion() string }).XphUnion()
			if tag == "" {
				return toData(payload)
			}
			name := ""
			for i := range t.NumField() {
				if f := v.Field(i); f.Kind() == reflect.Pointer && !f.IsNil() {
					name = t.Field(i).Tag.Get("xph")
					break
				}
			}
			m := Map[Data]{{tag, name}}
			if fields, ok := toData(payload).(Map[Data]); ok {
				for _, pair := range fields {
					m.Set(pair.Key, pair.Value)
				}
			}
			return m
		}
		m := Map[Data]{}
		for _, f := range fieldsOf(t) {
			value := v.Field(f.index)
			if f.extra {
				if extra, ok := toData(value).(Map[Data]); ok {
					for _, pair := range extra {
						m.Set(pair.Key, pair.Value)
					}
				}
				continue
			}
			if f.optional && value.Kind() == reflect.Pointer && value.IsNil() {
				continue
			}
			m = append(m, Pair[Data]{f.name, toData(value)})
		}
		return m
	}
	return nil
}

// dateText writes a date as JavaScript's toISOString does: years outside 0-9999 have a sign and
// six digits, the only form in which JavaScript reads them.
func dateText(date Date) string {
	date = date.UTC()
	rest := date.Format("-01-02T15:04:05.000Z")
	if year := date.Year(); year < 0 || year > 9999 {
		return fmt.Sprintf("%+07d", year) + rest
	}
	return fmt.Sprintf("%04d", date.Year()) + rest
}

// parseDate reads RFC 3339, and the years that dateText writes with a sign.
func parseDate(text string) (Date, error) {
	if len(text) < 7 || (text[0] != '+' && text[0] != '-') {
		return time.Parse(time.RFC3339, text)
	}
	year, err := strconv.Atoi(text[:7])
	if err != nil {
		return Date{}, err
	}
	// The calendar repeats every 400 years.
	near := 2000 + (year%400+400)%400
	date, err := time.Parse(time.RFC3339, strconv.Itoa(near)+text[7:])
	if err != nil {
		return Date{}, err
	}
	return date.AddDate(year-near, 0, 0), nil
}

// describe says how a value appears in "invalid type" errors.
func describe(data Data) string {
	switch v := data.(type) {
	case nil:
		return "null"
	case bool:
		return fmt.Sprintf("boolean `%t`", v)
	case float64:
		text := strconv.FormatFloat(v, 'f', -1, 64)
		if math.IsInf(v, 0) || math.IsNaN(v) {
			text = NumberText(v)
		}
		if !math.IsInf(v, 0) && !math.IsNaN(v) && v == math.Trunc(v) {
			return "integer `" + text + "`"
		}
		return "floating point `" + text + "`"
	case string:
		return "string " + strconv.Quote(v)
	case []Data:
		return "sequence"
	case Map[Data]:
		return "map"
	}
	return fmt.Sprintf("%T", data)
}

func invalid(data Data, expected string) error {
	return fmt.Errorf("invalid type: %s, expected %s", describe(data), expected)
}

func unknownVariant(value string, expected []string) error {
	quoted := make([]string, len(expected))
	for i, v := range expected {
		quoted[i] = "`" + v + "`"
	}
	message := "unknown variant `" + value + "`, expected "
	switch len(quoted) {
	case 0:
		message += "nothing"
	case 1:
		message += quoted[0]
	case 2:
		message += quoted[0] + " or " + quoted[1]
	default:
		message += "one of " + strings.Join(quoted, ", ")
	}
	return errors.New(message)
}

// FromData converts Data into the value out points to, checked against its type.
func FromData(data Data, out any) error {
	v := reflect.ValueOf(out)
	if v.Kind() != reflect.Pointer || v.IsNil() {
		return errors.New("xph.FromData requires a non-nil pointer")
	}
	return fromData(normalize(data), v.Elem())
}

// normalize converts values a caller may put in Data, such as ints and Go maps, to Data's
// own shapes.
func normalize(data Data) Data {
	switch data.(type) {
	case nil, bool, float64, string:
		return data
	}
	switch v := data.(type) {
	case []Data:
		for _, item := range v {
			switch item.(type) {
			case nil, bool, float64, string:
			default:
				return ToData(data)
			}
		}
		return v
	}
	return ToData(data)
}

func typeName(t reflect.Type) string {
	if t.Name() != "" {
		return t.Name()
	}
	return t.String()
}

func fromData(data Data, v reflect.Value) error {
	t := v.Type()
	switch t.Kind() {
	case reflect.Pointer:
		if data == nil {
			v.SetZero()
			return nil
		}
		elem := reflect.New(t.Elem())
		if err := fromData(data, elem.Elem()); err != nil {
			return err
		}
		v.Set(elem)
		return nil
	case reflect.Interface:
		if t == scalarType {
			switch data.(type) {
			case bool, float64, string:
			default:
				return errors.New("data did not match any variant of untagged enum Scalar")
			}
		}
		if data == nil {
			v.SetZero()
		} else {
			v.Set(reflect.ValueOf(data))
		}
		return nil
	case reflect.String:
		text, ok := data.(string)
		if t.Implements(enumType) {
			if !ok {
				return invalid(data, "variant identifier")
			}
			values := reflect.Zero(t).Interface().(interface{ XphValues() []string }).XphValues()
			for _, value := range values {
				if value == text {
					v.SetString(text)
					return nil
				}
			}
			return unknownVariant(text, values)
		}
		if !ok {
			return invalid(data, "a string")
		}
		v.SetString(text)
		return nil
	case reflect.Float32, reflect.Float64:
		n, ok := data.(float64)
		if !ok {
			return invalid(data, "f64")
		}
		v.SetFloat(n)
		return nil
	case reflect.Bool:
		b, ok := data.(bool)
		if !ok {
			return invalid(data, "a boolean")
		}
		v.SetBool(b)
		return nil
	case reflect.Slice:
		if t.Implements(orderedType) {
			m, ok := data.(Map[Data])
			if !ok {
				return invalid(data, "a map")
			}
			out := reflect.MakeSlice(t, len(m), len(m))
			for i, pair := range m {
				entry := out.Index(i)
				entry.Field(0).SetString(pair.Key)
				if err := fromData(pair.Value, entry.Field(1)); err != nil {
					return err
				}
			}
			v.Set(out)
			return nil
		}
		list, ok := data.([]Data)
		if !ok {
			return invalid(data, "a sequence")
		}
		out := reflect.MakeSlice(t, len(list), len(list))
		for i, item := range list {
			if err := fromData(item, out.Index(i)); err != nil {
				return err
			}
		}
		v.Set(out)
		return nil
	case reflect.Struct:
		switch {
		case t == nullType || t == undefinedType:
			if data != nil {
				return invalid(data, "unit")
			}
			return nil
		case t == dateType:
			text, ok := data.(string)
			if !ok {
				return invalid(data, "a date")
			}
			date, err := parseDate(text)
			if err != nil {
				return invalid(data, "a date")
			}
			v.Set(reflect.ValueOf(date))
			return nil
		case t.Implements(unionType):
			return unionFromData(data, v)
		}
		m, ok := data.(Map[Data])
		if !ok {
			return invalid(data, "struct "+typeName(t))
		}
		rest := append(Map[Data](nil), m...)
		var extra *field
		for _, f := range fieldsOf(t) {
			if f.extra {
				extra = &f
				continue
			}
			value, found := rest.Get(f.name)
			rest.Delete(f.name)
			target := v.Field(f.index)
			if !found {
				switch target.Kind() {
				case reflect.Pointer, reflect.Interface:
					target.SetZero()
					continue
				}
				if target.Type() == nullType {
					continue
				}
				return errors.New("missing field `" + f.name + "`")
			}
			if err := fromData(value, target); err != nil {
				return err
			}
		}
		if extra != nil {
			return fromData(rest, v.Field(extra.index))
		}
		return nil
	}
	return fmt.Errorf("xph: unsupported type %s", t)
}

func unionFromData(data Data, v reflect.Value) error {
	t := v.Type()
	name := typeName(t)
	tag := reflect.Zero(t).Interface().(interface{ XphUnion() string }).XphUnion()
	v.SetZero()
	if tag == "" {
		for i := range t.NumField() {
			elem := reflect.New(t.Field(i).Type.Elem())
			if fromData(data, elem.Elem()) == nil {
				v.Field(i).Set(elem)
				return nil
			}
		}
		return errors.New("data did not match any variant of untagged enum " + name)
	}
	m, ok := data.(Map[Data])
	if !ok {
		return invalid(data, "internally tagged enum "+name)
	}
	value, found := m.Get(tag)
	if !found {
		return errors.New("missing field `" + tag + "`")
	}
	text, ok := value.(string)
	if !ok {
		return invalid(value, "variant identifier")
	}
	rest := append(Map[Data](nil), m...)
	rest.Delete(tag)
	var names []string
	for i := range t.NumField() {
		variant := t.Field(i).Tag.Get("xph")
		names = append(names, variant)
		if variant == text {
			elem := reflect.New(t.Field(i).Type.Elem())
			if err := fromData(rest, elem.Elem()); err != nil {
				return err
			}
			v.Field(i).Set(elem)
			return nil
		}
	}
	return unknownVariant(text, names)
}

// EncodeJSON encodes a value as JSON through ToData: keys keep their order. NaN and ±Inf,
// which JSON cannot represent, encode as null.
func EncodeJSON(value any) ([]byte, error) {
	var buffer bytes.Buffer
	if err := writeJSON(&buffer, ToData(value), false); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

// writeJSON writes data as JSON. With infinity, ±Inf is ±1e999, which JavaScript reads as
// Infinity and other readers may reject.
func writeJSON(w *bytes.Buffer, data Data, infinity bool) error {
	switch v := data.(type) {
	case nil:
		w.WriteString("null")
	case bool:
		w.WriteString(strconv.FormatBool(v))
	case float64:
		if infinity && math.IsInf(v, 1) {
			w.WriteString("1e999")
		} else if infinity && math.IsInf(v, -1) {
			w.WriteString("-1e999")
		} else if math.IsNaN(v) || math.IsInf(v, 0) {
			w.WriteString("null")
		} else {
			// As JavaScript prints it: 1000000, not 1e+06.
			w.WriteString(NumberText(v))
		}
	case string:
		writeString(w, v)
	case []Data:
		w.WriteByte('[')
		for i, item := range v {
			if i > 0 {
				w.WriteByte(',')
			}
			if err := writeJSON(w, item, infinity); err != nil {
				return err
			}
		}
		w.WriteByte(']')
	case Map[Data]:
		w.WriteByte('{')
		for i, pair := range v {
			if i > 0 {
				w.WriteByte(',')
			}
			writeString(w, pair.Key)
			w.WriteByte(':')
			if err := writeJSON(w, pair.Value, infinity); err != nil {
				return err
			}
		}
		w.WriteByte('}')
	default:
		return fmt.Errorf("xph: cannot encode %T", data)
	}
	return nil
}

func writeString(w *bytes.Buffer, text string) {
	encoder := json.NewEncoder(w)
	encoder.SetEscapeHTML(false)
	_ = encoder.Encode(text)
	// Encode ends with a newline.
	w.Truncate(w.Len() - 1)
}

// ParseJSON parses JSON into Data, keeping object key order.
func ParseJSON(text []byte) (Data, error) {
	decoder := json.NewDecoder(bytes.NewReader(text))
	decoder.UseNumber()
	data, err := parseValue(decoder)
	if err != nil {
		return nil, err
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, errors.New("trailing data after JSON value")
	}
	return data, nil
}

func parseValue(decoder *json.Decoder) (Data, error) {
	token, err := decoder.Token()
	if err != nil {
		return nil, err
	}
	switch v := token.(type) {
	case json.Delim:
		switch v {
		case '[':
			list := []Data{}
			for decoder.More() {
				item, err := parseValue(decoder)
				if err != nil {
					return nil, err
				}
				list = append(list, item)
			}
			_, err := decoder.Token()
			return list, err
		case '{':
			m := Map[Data]{}
			// Positions of the keys, so a repeated key replaces its value in place without
			// a scan: parsing stays linear in the number of keys.
			positions := map[string]int{}
			for decoder.More() {
				token, err := decoder.Token()
				if err != nil {
					return nil, err
				}
				value, err := parseValue(decoder)
				if err != nil {
					return nil, err
				}
				key := token.(string)
				if i, ok := positions[key]; ok {
					m[i].Value = value
					continue
				}
				positions[key] = len(m)
				m = append(m, Pair[Data]{key, value})
			}
			_, err := decoder.Token()
			return m, err
		}
	case json.Number:
		return strconv.ParseFloat(string(v), 64)
	case string, bool, nil:
		return v, nil
	}
	return nil, fmt.Errorf("unexpected JSON token %v", token)
}

// DecodeJSON decodes JSON into the value out points to, through FromData.
func DecodeJSON(text []byte, out any) error {
	data, err := ParseJSON(text)
	if err != nil {
		return err
	}
	return FromData(data, out)
}

// PublicField is an entry of an island's data; see PublicObject.
type PublicField struct {
	key   string
	value Data
	omit  bool
}

// Public makes an entry of an island's data. With omit, it is left out when its value is missing.
func Public(key string, value Data, omit bool) PublicField {
	return PublicField{key, value, omit}
}

// PublicObject is an island's data written as an object literal.
func PublicObject(fields ...PublicField) Data {
	m := Map[Data]{}
	for _, field := range fields {
		if !field.omit || field.value != nil {
			m = append(m, Pair[Data]{field.key, field.value})
		}
	}
	return m
}

// PublicJSON is the JSON text of an island's data.
func PublicJSON(data Data) string {
	var buffer bytes.Buffer
	if err := writeJSON(&buffer, ToData(data), true); err != nil {
		panic(NewError(err.Error()))
	}
	return plainJSON(buffer.String())
}

// plainJSON writes the characters that encoding/json escapes and JavaScript does not.
func plainJSON(text string) string {
	if !strings.Contains(text, `\u`) {
		return text
	}
	var out strings.Builder
	for i := 0; i < len(text); i++ {
		if text[i] != '\\' {
			out.WriteByte(text[i])
			continue
		}
		if i+6 <= len(text) {
			switch text[i : i+6] {
			case `\u2028`:
				out.WriteRune('\u2028')
				i += 5
				continue
			case `\u2029`:
				out.WriteRune('\u2029')
				i += 5
				continue
			case `\ufffd`:
				out.WriteRune('\ufffd')
				i += 5
				continue
			}
		}
		// The next character is part of this escape, such as a second backslash.
		out.WriteString(text[i : i+2])
		i++
	}
	return out.String()
}
