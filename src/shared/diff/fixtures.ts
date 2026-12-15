export const MULTI_STATUS_PATCH = `diff --git a/added.txt b/added.txt
new file mode 100644
index 0000000..c15acb9
--- /dev/null
+++ b/added.txt
@@ -0,0 +1,2 @@
+brand new file
+with two lines
diff --git a/doomed.txt b/doomed.txt
deleted file mode 100644
index 51d140e..0000000
--- a/doomed.txt
+++ /dev/null
@@ -1,2 +0,0 @@
-to be deleted
-line2
diff --git a/greet.ts b/greet.ts
index 3056cd1..109cadb 100644
--- a/greet.ts
+++ b/greet.ts
@@ -1,3 +1,7 @@
 export function greet(name: string): string {
-  return \`hello \${name}\`;
+  return \`hi \${name}\`;
+}
+
+export function shout(name: string): string {
+  return greet(name).toUpperCase();
 }
diff --git a/img.png b/img.png
index 4488d3f..1332eb8 100644
Binary files a/img.png and b/img.png differ
diff --git a/oldname.txt b/newname.txt
similarity index 100%
rename from oldname.txt
rename to newname.txt
diff --git a/notes.txt b/notes.txt
index 9405325..91ac79b 100644
--- a/notes.txt
+++ b/notes.txt
@@ -1,5 +1,6 @@
 a
-b
+B
 c
 d
 e
+f
`;

export const RENAME_WITH_EDIT_PATCH = `diff --git a/newname.txt b/final.txt
similarity index 75%
rename from newname.txt
rename to final.txt
index f7010dd..7d0b036 100644
--- a/newname.txt
+++ b/final.txt
@@ -1,5 +1,5 @@
 renamed content line1
-line2
+line2 edited
 line3
 line4
 line5
`;

export const QUOTED_BINARY_RENAME_PATCH = String.raw`diff --git a/big-old.bin b/big-new.bin
similarity index 99%
rename from big-old.bin
rename to big-new.bin
index b17c966..29efdac 100644
Binary files a/big-old.bin and b/big-new.bin differ
diff --git "a/caf\303\251-old.bin" "b/caf\303\251-new.bin"
similarity index 99%
rename from "caf\303\251-old.bin"
rename to "caf\303\251-new.bin"
index b17c966..29efdac 100644
Binary files "a/caf\303\251-old.bin" and "b/caf\303\251-new.bin" differ
diff --git a/t.txt b/t.txt
index 8e27be7..f483c77 100644
--- a/t.txt
+++ b/t.txt
@@ -1 +1 @@
-text
+text2
`;

export const RENAMES_PATCH = `diff --git a/src/old-edit.txt b/src/edit.txt
similarity index 69%
rename from src/old-edit.txt
rename to src/edit.txt
index abf8f72..88622b9 100644
--- a/src/old-edit.txt
+++ b/src/edit.txt
@@ -1,5 +1,5 @@
 edit line1
-edit line2
+edit line2 changed
 edit line3
 edit line4
 edit line5
diff --git a/src/old-pure.txt b/src/pure.txt
similarity index 100%
rename from src/old-pure.txt
rename to src/pure.txt
`;

export const ONE_HUNK_PATCH = `diff --git a/src/foo.ts b/src/foo.ts
index 7624304..9ec2034 100644
--- a/src/foo.ts
+++ b/src/foo.ts
@@ -8,7 +8,9 @@ ctx7
 ctx8
 ctx9
 ctx10
-old11
+new11
+new12
+new13
 ctx12
 ctx13
 ctx14
`;

export const TWO_FILE_PATCH = `diff --git a/src/foo.ts b/src/foo.ts
index 1111111..2222222 100644
--- a/src/foo.ts
+++ b/src/foo.ts
@@ -10,3 +10,5 @@
 ctx10
-old11
+new11
+new12
+new13
 ctx14
diff --git a/src/bar.ts b/src/bar.ts
index 3333333..4444444 100644
--- a/src/bar.ts
+++ b/src/bar.ts
@@ -1,2 +1,3 @@
 keep1
+added2
 keep3
`;

export const TWO_HUNKS_PATCH = `diff --git a/src/two-hunks.txt b/src/two-hunks.txt
index b5c3d22..f6d80db 100644
--- a/src/two-hunks.txt
+++ b/src/two-hunks.txt
@@ -1,6 +1,6 @@
 line1
 line2
-line3
+line3 changed
 line4
 line5
 line6
@@ -27,7 +27,7 @@ line26
 line27
 line28
 line29
-line30
+line30 changed
 line31
 line32
 line33
`;

export const SPACED_NAME_PATCH = `diff --git a/sp ace.txt b/sp ace.txt
new file mode 100644
index 0000000..587be6b
--- /dev/null
+++ b/sp ace.txt\t
@@ -0,0 +1 @@
+x
`;

export function buildManyFilesPatch(fileCount: number, linesPerFile: number): string {
  return Array.from({ length: fileCount }, (_, fileIndex) => {
    const name = `src/file-${String(fileIndex).padStart(2, "0")}.ts`;
    const lines = Array.from(
      { length: linesPerFile },
      (_unused, line) => `+export const v${fileIndex}_${line} = ${line};`,
    );
    return [
      `diff --git a/${name} b/${name}`,
      "new file mode 100644",
      "index 0000000..1111111",
      "--- /dev/null",
      `+++ b/${name}`,
      `@@ -0,0 +1,${linesPerFile} @@`,
      ...lines,
      "",
    ].join("\n");
  }).join("");
}

export function buildManyHunksPatch(hunkCount: number): string {
  const name = "src/many-hunks.ts";
  const hunks = Array.from({ length: hunkCount }, (_, index) => {
    const line = 10 + 20 * index;
    return [`@@ -${line} +${line} @@`, `-old ${line}`, `+new ${line}`];
  });
  return [
    `diff --git a/${name} b/${name}`,
    "index 1111111..2222222 100644",
    `--- a/${name}`,
    `+++ b/${name}`,
    ...hunks.flat(),
    "",
  ].join("\n");
}

export function buildPathsPatch(paths: readonly string[], linesPerFile: number): string {
  return paths
    .map((path, fileIndex) => {
      const lines = Array.from(
        { length: linesPerFile },
        (_, line) => `+export const v${fileIndex}_${line} = ${line};`,
      );
      return [
        `diff --git a/${path} b/${path}`,
        "new file mode 100644",
        "index 0000000..1111111",
        "--- /dev/null",
        `+++ b/${path}`,
        `@@ -0,0 +1,${linesPerFile} @@`,
        ...lines,
        "",
      ].join("\n");
    })
    .join("");
}

export function buildHugeAdditionPatch(lineCount: number): string {
  const lines = Array.from({ length: lineCount }, (_, index) => `+const value${index} = ${index};`);
  return [
    "diff --git a/huge.ts b/huge.ts",
    "new file mode 100644",
    "index 0000000..1111111",
    "--- /dev/null",
    "+++ b/huge.ts",
    `@@ -0,0 +1,${lineCount} @@`,
    ...lines,
    "",
  ].join("\n");
}

export const MOVED_BLOCK_PATCH = `diff --git a/src/moved-from.ts b/src/moved-from.ts
index 1111111..2222222 100644
--- a/src/moved-from.ts
+++ b/src/moved-from.ts
@@ -1,13 +1,5 @@
 import { helper } from "./helper";
 
-export function formatTitle(input: string): string {
-  const trimmed = input.trim();
-  if (trimmed.length === 0) {
-    return "untitled";
-  }
-  return trimmed.toUpperCase();
-}
-
 export function render(input: string): string {
   return helper(formatTitle(input));
 }
diff --git a/src/moved-to.ts b/src/moved-to.ts
index 3333333..4444444 100644
--- a/src/moved-to.ts
+++ b/src/moved-to.ts
@@ -1,5 +1,13 @@
 export const VERSION = 1;
 
+export function formatTitle(input: string): string {
+    const trimmed = input.trim();
+    if (trimmed.length === 0) {
+      return "untitled";
+    }
+    return trimmed.toUpperCase();
+}
+
 export function version(): string {
   return "v" + VERSION;
 }
`;

export const IN_FILE_MOVE_PATCH = `diff --git a/src/reindented.ts b/src/reindented.ts
index 5555555..6666666 100644
--- a/src/reindented.ts
+++ b/src/reindented.ts
@@ -1,6 +1,6 @@
 export function pad(value: string): string {
-  if (value.length > 3) {
-    return value;
-  }
+    if (value.length > 3) {
+      return value;
+    }
   return value.padStart(3, "0");
 }
diff --git a/src/reorder.ts b/src/reorder.ts
index 7777777..8888888 100644
--- a/src/reorder.ts
+++ b/src/reorder.ts
@@ -1,12 +1,12 @@
-function alpha(value: number): number {
-  return value + 1;
-}
-
 function beta(value: number): number {
   return value * 2;
 }
 
+function alpha(value: number): number {
+  return value + 1;
+}
+
 export const table = {
   alpha,
   beta,
 };
`;

export const NEAR_MISS_MOVE_PATCH = `diff --git a/src/near-a.ts b/src/near-a.ts
index 9999999..aaaaaaa 100644
--- a/src/near-a.ts
+++ b/src/near-a.ts
@@ -1,12 +1,2 @@
-export function optionsFor(kind: string): Options {
-  const base = defaults();
-  const merged = Object.assign({}, base);
-  merged.kind = kind;
-  merged.retries = 3;
-  merged.timeout = 5000;
-  merged.verbose = false;
-  merged.label = kind + "-a";
-  merged.order = 1;
-  return merged;
-}
+export const optionsFor = memoize(buildOptions);
 
diff --git a/src/near-b.ts b/src/near-b.ts
index bbbbbbb..ccccccc 100644
--- a/src/near-b.ts
+++ b/src/near-b.ts
@@ -1,1 +1,13 @@
+export function optionsFor(kind: string): Options {
+  const base = defaults();
+  const merged = Object.assign({}, base);
+  merged.strategy = "eager";
+  merged.window = 12;
+  merged.cache = true;
+  merged.label = kind + "-b";
+  merged.order = 2;
+  merged.tag = "b";
+  merged.extra = null;
+  return merged;
+}
 
`;

export function buildMovedLinesPatch(fileCount: number, linesPerFile: number): string {
  const body = (fileIndex: number): string[] =>
    Array.from(
      { length: linesPerFile },
      (_unused, line) => `export const moved${fileIndex}_${line} = ${line} * ${fileIndex + 1};`,
    );
  return Array.from({ length: fileCount }, (_unused, fileIndex) => {
    const name = `src/moved-${String(fileIndex).padStart(3, "0")}.ts`;
    const removed = body(fileIndex).map((line) => `-${line}`);
    const added = body((fileIndex + fileCount - 1) % fileCount).map((line) => `+${line}`);
    return [
      `diff --git a/${name} b/${name}`,
      "index 1111111..2222222 100644",
      `--- a/${name}`,
      `+++ b/${name}`,
      `@@ -1,${linesPerFile + 1} +1,${linesPerFile + 1} @@`,
      ...removed,
      ...added,
      " // tail",
      "",
    ].join("\n");
  }).join("");
}

export const MYERS_PATCH = `diff --git a/src/loop.c b/src/loop.c
index fe91b24..9f12e17 100644
--- a/src/loop.c
+++ b/src/loop.c
@@ -7,7 +7,7 @@ foo();
 int g() {
 return x;
 x++;
-int f() {
+int g() {
 bar();
 }
 x++;
@@ -18,13 +18,10 @@ bar();
 bar();
 foo();
 }
-foo();
 int g() {
-}
 x++;
 }
 int g() {
-return x;
-x++;
 int g() {
+return x;
 int g() {
`;

export const HISTOGRAM_PATCH = `diff --git a/src/loop.c b/src/loop.c
index fe91b24..9f12e17 100644
--- a/src/loop.c
+++ b/src/loop.c
@@ -7,24 +7,21 @@ foo();
 int g() {
 return x;
 x++;
-int f() {
-bar();
-}
-x++;
-bar();
-}
-
-
-bar();
-foo();
-}
-foo();
 int g() {
+bar();
 }
 x++;
+bar();
 }
+
+
+bar();
+foo();
+}
+int g() {
+x++;
+}
+int g() {
 int g() {
 return x;
-x++;
-int g() {
 int g() {
`;

export const STALE_BASE_HOST_PATCH = `diff --git a/src/list.txt b/src/list.txt
index 12f810b..fb1cdf0 100644
--- a/src/list.txt
+++ b/src/list.txt
@@ -2,7 +2,7 @@ line 1
 line 2 (from main)
 line 3
 line 4
-line 5
+line 5 (from the pr)
 line 6
 line 7
 line 8
@@ -15,6 +15,6 @@ line 14
 line 15
 line 16
 line 17
-line 18
+line 18 (from the pr)
 line 19
 line 20
`;

export const STALE_BASE_LOCAL_PATCH = `diff --git a/src/config.ts b/src/config.ts
index 982290e..181bbd0 100644
--- a/src/config.ts
+++ b/src/config.ts
@@ -1,2 +1,2 @@
-export const retries = 3;
+export const retries = 5;
 export const timeoutMs = 1000;
diff --git a/src/list.txt b/src/list.txt
index c4352f8..fb1cdf0 100644
--- a/src/list.txt
+++ b/src/list.txt
@@ -1,8 +1,8 @@
 line 1
-line 2
+line 2 (from main)
 line 3
 line 4
-line 5
+line 5 (from the pr)
 line 6
 line 7
 line 8
@@ -15,6 +15,6 @@ line 14
 line 15
 line 16
 line 17
-line 18
+line 18 (from the pr)
 line 19
 line 20
`;

export const QUOTED_PATH_HOST_PATCH = String.raw`diff --git "a/Day01-20/11.\345\270\270\347\224\250\346\225\260\346\215\256\347\273\223\346\236\204\344\271\213\345\255\227\347\254\246\344\270\262.md" "b/Day01-20/11.\345\270\270\347\224\250\346\225\260\346\215\256\347\273\223\346\236\204\344\271\213\345\255\227\347\254\246\344\270\262.md"
index 38e2ffc807..3bc7023f20 100755
--- "a/Day01-20/11.\345\270\270\347\224\250\346\225\260\346\215\256\347\273\223\346\236\204\344\271\213\345\255\227\347\254\246\344\270\262.md"
+++ "b/Day01-20/11.\345\270\270\347\224\250\346\225\260\346\215\256\347\273\223\346\236\204\344\271\213\345\255\227\347\254\246\344\270\262.md"
@@ -4,7 +4,7 @@
 
 <img src="res/day11/eniac.jpg" style="zoom:50%;">
 
-随着时间的推移，虽然数值运算仍然是计算机日常工作中最为重要的组成部分，但是今天的计算机还要处理大量的以文本形式存在的信息。如果我们希望通过 Python 程序来操作本这些文本信息，就必须要先了解字符串这种数据类型以及与它相关的运算和方法。
+随着时间的推移，虽然数值运算仍然是计算机日常工作中最为重要的组成部分，但是今天的计算机还要处理大量的以文本形式存在的信息。如果我们希望通过 Python 程序来操作这些文本信息，就必须要先了解字符串这种数据类型以及与它相关的运算和方法。
 
 ### 字符串的定义
 
`;

export const QUOTED_PATH_LOCAL_PATCH = `diff --git a/Day01-20/11.常用数据结构之字符串.md b/Day01-20/11.常用数据结构之字符串.md
index 38e2ffc807..3bc7023f20 100755
--- a/Day01-20/11.常用数据结构之字符串.md
+++ b/Day01-20/11.常用数据结构之字符串.md
@@ -4,7 +4,7 @@
 
 <img src="res/day11/eniac.jpg" style="zoom:50%;">
 
-随着时间的推移，虽然数值运算仍然是计算机日常工作中最为重要的组成部分，但是今天的计算机还要处理大量的以文本形式存在的信息。如果我们希望通过 Python 程序来操作本这些文本信息，就必须要先了解字符串这种数据类型以及与它相关的运算和方法。
+随着时间的推移，虽然数值运算仍然是计算机日常工作中最为重要的组成部分，但是今天的计算机还要处理大量的以文本形式存在的信息。如果我们希望通过 Python 程序来操作这些文本信息，就必须要先了解字符串这种数据类型以及与它相关的运算和方法。
 
 ### 字符串的定义
 
`;
