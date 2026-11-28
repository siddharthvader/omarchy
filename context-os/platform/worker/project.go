// context-project runs a bounded, declarative transform on a single input projection.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
)

type Row map[string]any
type Filter struct {
	Field string
	Value string
}
type Program struct {
	Title     string
	Columns   []string
	Filters   []Filter
	Group     string
	Measure   string
	Numeric   string
	Sort      string
	Direction string
	Display   string
}
type Job struct {
	Program Program
	Rows    []Row
}

func value(x any) string {
	if x == nil {
		return ""
	}
	return fmt.Sprint(x)
}
func run(j Job) ([]Row, error) {
	p := j.Program
	if len(j.Rows) > 200 || len(p.Columns) == 0 || len(p.Columns) > 12 || len(p.Filters) > 4 {
		return nil, fmt.Errorf("projection size exceeds limit")
	}
	rows := []Row{}
	groups := map[string]int{}
	for _, row := range j.Rows {
		match := true
		for _, f := range p.Filters {
			if !strings.EqualFold(value(row[f.Field]), f.Value) {
				match = false
				break
			}
		}
		if !match {
			continue
		}
		if p.Measure == "none" {
			out := Row{}
			for _, c := range p.Columns {
				out[c] = row[c]
			}
			rows = append(rows, out)
			continue
		}
		if p.Measure != "count" && p.Measure != "sum" {
			return nil, fmt.Errorf("unknown measure")
		}
		groupKey := "all"
		if p.Group != "" {
			encoded, err := json.Marshal(row[p.Group])
			if err != nil {
				return nil, err
			}
			groupKey = string(encoded)
		}
		index, exists := groups[groupKey]
		if !exists {
			index = len(rows)
			groups[groupKey] = index
			aggregate := Row{"total": float64(0)}
			if p.Group != "" {
				aggregate[p.Group] = row[p.Group]
			}
			rows = append(rows, aggregate)
		}
		increment := float64(1)
		if p.Measure == "sum" {
			var numeric bool
			increment, numeric = row[p.Numeric].(float64)
			if !numeric {
				return nil, fmt.Errorf("sum requires numeric inputs")
			}
		}
		rows[index]["total"] = rows[index]["total"].(float64) + increment
	}
	if p.Measure != "none" && p.Group == "" && len(rows) == 0 {
		rows = append(rows, Row{"total": 0})
	}
	if p.Sort != "" {
		sort.SliceStable(rows, func(i, k int) bool {
			a, b := rows[i][p.Sort], rows[k][p.Sort]
			if p.Direction == "desc" {
				a, b = b, a
			}
			x, xok := a.(float64)
			y, yok := b.(float64)
			if xok && yok {
				return x < y
			}
			return strings.ToLower(value(a)) < strings.ToLower(value(b))
		})
	}
	return rows, nil
}
func main() {
	var j Job
	in, err := io.ReadAll(io.LimitReader(os.Stdin, 1024*1024+1))
	if err == nil && len(in) > 1024*1024 {
		err = fmt.Errorf("input too large")
	}
	if err == nil {
		err = json.Unmarshal(in, &j)
	}
	if err == nil {
		var result []Row
		result, err = run(j)
		if err == nil {
			err = json.NewEncoder(os.Stdout).Encode(result)
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
