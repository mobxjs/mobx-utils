import { deepObserve } from "../src/mobx-utils"
import { observable, $mobx, IObjectDidChange } from "mobx"
import * as cloneDeepWith from "lodash.clonedeepwith"

function cleanChange(change, includeObject = true) {
    return cloneDeepWith(change, (value, key) => {
        if (key === $mobx) return null
        if (key === "object" && !includeObject) return null
    })
}

function assertChanges<T>(x: T, fn: (x: T) => void) {
    const target = observable(x)
    const events: any[] = []

    const d = deepObserve(target, (change, path) => {
        events.push([path, cleanChange(change, false)])
    })

    fn(target)

    expect(events).toMatchSnapshot()
}

test("not throwing on primitive value changes", () => {
    // deepObserve uses a WeakMap to track what is being observed.
    // WeakMaps can only contain objects as their keys, not primitive values.
    // Certain JS runtimes throw when passing a non-object to #get, #set or #has.
    // deepObserve should not throw on primitive value changes, but still observe them.
    expect(() => {
        const x = observable({ a: 1 })
        const d = deepObserve(x, (change: any) => {
            expect(change.oldValue).toBe(1)
            expect(change.newValue).toBe(2)
        })

        x.a = 2
    }).not.toThrow()
})

test("basic & dispose", () => {
    const x = observable({ a: 1, b: { z: 3 } })
    const events: any[] = []

    const d = deepObserve(x, (change, path) => {
        events.push([path, cleanChange(change)])
    })

    x.a = 2
    x.b.z = 4
    d()
    x.a = 3
    x.b.z = 5
    expect(events).toMatchSnapshot()
})

test("deep", () => {
    assertChanges(
        {
            a: {
                b: {
                    c: 3,
                },
            },
        },
        (x) => {
            x.a.b.c = 4
        }
    )
})

test("add", () => {
    assertChanges({}, (x: any) => {
        x.a = 3
    })
})

test("delete", () => {
    assertChanges<{ x?: number }>({ x: 1 }, (x) => {
        delete x.x
    })
})

test("cleanup", () => {
    const a = observable({ b: 1 })
    const x = observable<{ a?: { b: number } }>({ a })
    const events: any[] = []

    const d = deepObserve(x, (change, path) => {
        events.push([path, cleanChange(change)])
    })

    a.b = 2
    delete x.a
    a.b = 3 // should not be visible
    expect(events).toMatchSnapshot()
})

test("throw on double entry", () => {
    const a = observable({ b: 1 })
    const x = observable({ a })
    const events: any[] = []

    const d = deepObserve(x, (change, path) => {
        events.push([path, cleanChange(change)])
    })

    expect(() => {
        ;(x as any).b = a
    }).toThrow("trying to assign it to '/b', but it already exists at '/a'")
})

test("array", () => {
    assertChanges([1, 2, { x: 3 }], (ar: any) => {
        ar.splice(1, 1, { x: 1 }, { x: 2 })
        ar[1].x = "a"
        ar[2].x = "b"
        ar[3].x = "c"
        ar.splice(0, 3)
        ar.push({ x: "B" })
        ar[0].x = "A"
    })
})

test("map", () => {
    assertChanges({}, (o: any) => {
        const x = observable.map({})
        o.x = x
        x.set("a", { a: 1 })
        x.get("a").a = 2
        x.set("a", 3)
        x.delete("a")
    })
})

test("set additions and deletions report the set path and root", () => {
    const root = observable({ items: observable.set<number>() })
    const events: any[] = []
    const dispose = deepObserve(root, (change, path, target) => {
        expect(target).toBe(root)
        expect(change.object).toBe(root.items)
        events.push([path, change.type])
    })

    root.items.add(1).add(2).add(2)
    root.items.delete(1)
    root.items.clear()
    dispose()
    root.items.add(3)
    expect(events).toEqual([
        ["items", "add"],
        ["items", "add"],
        ["items", "delete"],
        ["items", "delete"],
    ])
})

test("root set observes the stored observable when adding a plain object", () => {
    const root = observable.set<{ nested: { value: number } }>()
    const events: string[] = []
    const dispose = deepObserve(root, (change, path) => events.push(change.type + ":" + path))
    const input = { nested: { value: 0 } }
    root.add(input)
    const stored = Array.from(root)[0]
    expect(stored).not.toBe(input)
    stored.nested.value++
    root.delete(stored)
    stored.nested.value++
    root.add(stored)
    stored.nested.value++
    dispose()
    stored.nested.value++
    expect(events).toEqual(["add:", "update:0/nested", "delete:", "add:", "update:0/nested"])
})

test("set paths follow iteration order after deletions, additions and clear", () => {
    const first = observable({ value: 0 })
    const second = observable({ value: 0 })
    const third = observable({ value: 0 })
    const root = observable({ items: observable.set<any>(["a", first, second]) })
    const paths: string[] = []
    const dispose = deepObserve(root, (change, path) => {
        if (change.type === "update") paths.push(path)
    })
    first.value++
    second.value++
    root.items.delete("a")
    root.items.delete(first)
    root.items.add(third)
    first.value++
    third.value++
    second.value++
    root.items.clear()
    second.value++
    third.value++
    dispose()
    expect(paths).toEqual(["items/1", "items/2", "items/1", "items/0"])
})

test("removing a parent detaches the set and its members", () => {
    const item = observable({ value: 0 })
    const set = observable.set([item])
    const root = observable.array([set])
    const paths: string[] = []
    const dispose = deepObserve(root, (change, path) => paths.push(path))
    item.value++
    root.pop()
    item.value++
    set.clear()
    dispose()
    expect(paths).toEqual(["0/0", ""])
})

test("a set added later keeps nested paths through a map and checks for aliases", () => {
    const item = observable({ count: 0 })
    const members = observable.set<any>([0, null, item])
    const root = observable.map<string, any>()
    const events: string[] = []
    const dispose = deepObserve(root, (change, path) => {
        if (change.observableKind === "set") {
            expect(change.object).toBe(members)
        }
        events.push(path)
    })
    root.set("items", members)
    item.count++
    members.delete(0)
    expect(() => root.set("other", item)).toThrow("it already exists at 'items/1'")
    item.count++
    dispose()
    expect(events).toEqual(["", "items/2", "items", "items/1"])
})
