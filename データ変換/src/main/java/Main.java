import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

public class Main {
    // 出力形式は "json" または "tsv" に設定します。
    private static final String OUTPUT_FORMAT = "tsv";
    private static final Pattern HTML_ENTITY = Pattern.compile("&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp);");

    public static void main(String[] args) {
        try {
            if (!OUTPUT_FORMAT.equalsIgnoreCase("json") && !OUTPUT_FORMAT.equalsIgnoreCase("tsv")) {
                throw new IllegalArgumentException("OUTPUT_FORMATは json または tsv にしてください。");
            }
            int count = convert(OUTPUT_FORMAT.equalsIgnoreCase("tsv"));
            System.out.println(count + "件のファイルをoutputに保存しました。");
        } catch (Exception e) {
            System.err.println("変換エラー: " + e.getMessage());
        }
    }

    private static int convert(boolean tsv) throws IOException {
        Path inputDir = Path.of("input");
        Path outputDir = Path.of("output");
        Files.createDirectories(outputDir);

        List<Path> files;
        try (Stream<Path> paths = Files.list(inputDir)) {
            files = paths.filter(p -> p.toString().toLowerCase().endsWith(".json"))
                         .sorted().collect(Collectors.toList());
        }
        if (files.isEmpty()) throw new IOException("inputフォルダにJSONファイルがありません。");

        for (Path file : files) {
            String source = Files.readString(file, StandardCharsets.UTF_8);
            List<Map<String, String>> records = new JsonReader(source).readRecords();
            String suffix = tsv ? "_抽出.tsv" : "_抽出.json";
            Path output = outputDir.resolve(file.getFileName().toString().replaceFirst("(?i)\\.json$", suffix));
            if (tsv) writeTsv(output, records);
            else writeJson(output, records);
        }
        return files.size();
    }

    private static void writeJson(Path output, List<Map<String, String>> records) throws IOException {
        StringBuilder text = new StringBuilder("[\n");
        for (int i = 0; i < records.size(); i++) {
            Map<String, String> record = records.get(i);
            text.append("  {\"識別子\": ").append(jsonValue(decodeCommonEncoding(record.get("識別子"))))
                .append(", \"ラベル\": ").append(jsonValue(decodeCommonEncoding(record.get("entity")))).append("}");
            if (i + 1 < records.size()) text.append(',');
            text.append('\n');
        }
        text.append("]\n");
        Files.writeString(output, text.toString(), StandardCharsets.UTF_8);
    }

    private static String jsonValue(String value) {
        if (value == null) return "null";
        StringBuilder escaped = new StringBuilder("\"");
        for (char c : value.toCharArray()) {
            switch (c) {
                case '"': escaped.append("\\\""); break;
                case '\\': escaped.append("\\\\"); break;
                case '\n': escaped.append("\\n"); break;
                case '\r': escaped.append("\\r"); break;
                case '\t': escaped.append("\\t"); break;
                default:
                    if (c < 0x20) escaped.append(String.format("\\u%04x", (int) c));
                    else escaped.append(c);
            }
        }
        return escaped.append('"').toString();
    }

    private static void writeTsv(Path output, List<Map<String, String>> records) throws IOException {
        StringBuilder text = new StringBuilder("識別子\tラベル\n");
        for (Map<String, String> record : records) {
            text.append(tsvCell(decodeCommonEncoding(record.get("識別子")))).append('\t')
                .append(tsvCell(decodeCommonEncoding(record.get("entity")))).append('\n');
        }
        Files.writeString(output, text.toString(), StandardCharsets.UTF_8);
    }

    private static String tsvCell(String value) {
        return value == null ? "" : value.replace("\t", " ").replace("\r", " ").replace("\n", " ");
    }

    private static String decodeCommonEncoding(String value) {
        if (value == null) return null;
        String decoded = value;
        // 二重エンコードされた値にも対応します。最大3回まで展開します。
        for (int i = 0; i < 3; i++) {
            String next = decodeHtmlEntities(decodePercentOnce(decoded));
            if (next.equals(decoded)) break;
            decoded = next;
        }
        return decoded;
    }

    private static String decodePercentOnce(String value) {
        if (!value.contains("%")) return value;
        try {
            // URI中の+は保持し、%XX表記をUTF-8として戻します。
            return URLDecoder.decode(value.replace("+", "%2B"), StandardCharsets.UTF_8);
        } catch (IllegalArgumentException e) {
            return value;
        }
    }

    private static String decodeHtmlEntities(String value) {
        Matcher matcher = HTML_ENTITY.matcher(value);
        StringBuffer result = new StringBuffer();
        while (matcher.find()) {
            String replacement = htmlEntityValue(matcher.group(1));
            if (replacement == null) replacement = matcher.group();
            matcher.appendReplacement(result, Matcher.quoteReplacement(replacement));
        }
        matcher.appendTail(result);
        return result.toString();
    }

    private static String htmlEntityValue(String entity) {
        switch (entity) {
            case "amp": return "&";
            case "lt": return "<";
            case "gt": return ">";
            case "quot": return "\"";
            case "apos": return "'";
            case "nbsp": return "\u00A0";
            default:
                try {
                    int codePoint = entity.startsWith("#x")
                            ? Integer.parseInt(entity.substring(2), 16)
                            : entity.startsWith("#") ? Integer.parseInt(entity.substring(1)) : -1;
                    return Character.isValidCodePoint(codePoint) ? new String(Character.toChars(codePoint)) : null;
                } catch (IllegalArgumentException e) {
                    return null;
                }
        }
    }

    // 入力JSONから識別子とentityだけ読み取り、その他の値は読み飛ばします。
    private static class JsonReader {
        private final String text;
        private int position;

        JsonReader(String text) { this.text = text; }

        List<Map<String, String>> readRecords() throws IOException {
            List<Map<String, String>> records = new ArrayList<>();
            space();
            expect('[');
            space();
            if (take(']')) return records;
            do {
                records.add(readRecord());
                space();
            } while (take(','));
            expect(']');
            space();
            if (position != text.length()) fail("JSONの末尾に余分な文字があります。");
            return records;
        }

        private Map<String, String> readRecord() throws IOException {
            Map<String, String> record = new LinkedHashMap<>();
            space();
            expect('{');
            space();
            if (take('}')) return record;
            do {
                space();
                String key = readString();
                space();
                expect(':');
                space();
                if (key.equals("識別子") || key.equals("entity")) record.put(key, readString());
                else skipValue();
                space();
            } while (take(','));
            expect('}');
            return record;
        }

        private String readString() throws IOException {
            expect('"');
            StringBuilder value = new StringBuilder();
            while (position < text.length()) {
                char c = text.charAt(position++);
                if (c == '"') return value.toString();
                if (c != '\\') { value.append(c); continue; }
                if (position >= text.length()) fail("文字列のエスケープが不正です。");
                char escape = text.charAt(position++);
                switch (escape) {
                    case '"': value.append('"'); break;
                    case '\\': value.append('\\'); break;
                    case '/': value.append('/'); break;
                    case 'b': value.append('\b'); break;
                    case 'f': value.append('\f'); break;
                    case 'n': value.append('\n'); break;
                    case 'r': value.append('\r'); break;
                    case 't': value.append('\t'); break;
                    case 'u':
                        if (position + 4 > text.length()) fail("Unicodeエスケープが不正です。");
                        try { value.append((char) Integer.parseInt(text.substring(position, position + 4), 16)); }
                        catch (NumberFormatException e) { fail("Unicodeエスケープが不正です。"); }
                        position += 4;
                        break;
                    default: fail("文字列のエスケープが不正です。");
                }
            }
            fail("文字列が閉じられていません。");
            return "";
        }

        private void skipValue() throws IOException {
            space();
            if (position >= text.length()) fail("JSONの値がありません。");
            char c = text.charAt(position);
            if (c == '"') { readString(); return; }
            if (c == '{' || c == '[') {
                char close = c == '{' ? '}' : ']';
                position++;
                space();
                if (take(close)) return;
                do {
                    space();
                    if (c == '{') { readString(); space(); expect(':'); }
                    skipValue();
                    space();
                } while (take(','));
                expect(close);
                return;
            }
            while (position < text.length() && ",]} \r\n\t".indexOf(text.charAt(position)) < 0) position++;
        }

        private void space() {
            while (position < text.length() && Character.isWhitespace(text.charAt(position))) position++;
        }

        private boolean take(char expected) {
            if (position < text.length() && text.charAt(position) == expected) { position++; return true; }
            return false;
        }

        private void expect(char expected) throws IOException {
            if (!take(expected)) fail("JSONの形式が正しくありません。位置: " + position);
        }

        private void fail(String message) throws IOException { throw new IOException(message); }
    }
}
