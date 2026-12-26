# Google Docs check

Please type a word right after this colon:

## Lists

- dash one
- dash two
  - nested with two spaces
    - and once more
* star one
* star two

1. first
2. second
   - inside a number

- [ ] open task
- [x] finished task

## Text

This is **bold**, __also bold__, *italic*, _also italic_, ~~gone~~, `code` and ==marked==.
This line follows without a blank line.
Two spaces at the end  
make a line break, and so does a backslash\
like this one.

A snake_case_word, 2 * 3 * 4, an \*escaped\* star, 5 < 7 & 8 > 6, an &amp; entity.

Umlauts äöüß, “quotes”, an emoji 🗒️ and a dash – here.


Two blank lines above.

> A quote
> over two lines

> [!NOTE]
> A callout

## Links

[A link](https://example.com/a_b?c=d&e=f), <https://example.com>, https://example.com/bare,
[a reference][ref], a [[Wiki link]] and a footnote[^1].

![A picture](https://www.google.com/images/branding/googlelogo/2x/googlelogo_color_92x30dp.png)

[ref]: https://example.com/reference "With a title"

[^1]: The text of the footnote.

## Blocks

| Left | Middle | Right |
| :--- | :----: | ----: |
| a    |   b    |     1 |
| `c`  | **d**  |    20 |

```js
function hello(name) {
  // four  spaces	and a tab
  return `Hello, ${name}`;
}
```

    indented code

---

Press <kbd>Ctrl</kbd> + <kbd>S</kbd>.<br>After a break.

<details>
<summary>More</summary>

Hidden text

</details>

$$
a_1 + b^2 = \frac{c}{d}
$$

The last line, without a line break after it.