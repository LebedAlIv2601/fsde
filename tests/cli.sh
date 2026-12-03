#!/usr/bin/env bash
# Тесты CLI `fsde`. Запуск: bash tests/cli.sh
# Без сети и без зависимостей: архив собирается из HEAD и отдаётся через file://.
# Каждый тест работает в собственном временном HOME и TMPDIR.
set -u

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
FSDE="${FSDE_BIN:-$ROOT/fsde}" # FSDE_BIN — для прогона на мутантах
WORK=$(mktemp -d "${TMPDIR:-/tmp}/fsde-tests.XXXXXXXX")
trap 'rm -rf -- "$WORK"' EXIT

PASS=0
FAIL=0
FAILED_NAMES=""

# Базовый архив из HEAD; пути внутри — fsde-main/...
BASE_ARCHIVE="$WORK/base.tar.gz"
git -C "$ROOT" archive --format=tar.gz --prefix=fsde-main/ -o "$BASE_ARCHIVE" HEAD

SKILLS=$(git -C "$ROOT" ls-tree --name-only HEAD skills/ | sed 's#^skills/##' | grep '^fsde-')
CONFIG_TEMPLATE="$ROOT/skills/fsde-dev-workflow/assets/dev-workflow.yaml"

# --- вспомогательные функции -------------------------------------------------

new_env() { # создаёт изолированные HOME и TMPDIR, выставляет переменные
    T=$(mktemp -d "$WORK/t.XXXXXXXX")
    HOME_DIR="$T/home"; TMP_DIR="$T/tmp"
    mkdir -p "$HOME_DIR" "$TMP_DIR"
    ARCHIVE="$BASE_ARCHIVE"
}

# Копия базового архива с правкой: mod_archive <команда в распакованном fsde-main>
mod_archive() {
    local d="$T/mod"
    rm -rf "$d"; mkdir -p "$d"
    tar -xzf "$BASE_ARCHIVE" -C "$d"
    (cd "$d/fsde-main" && eval "$1")
    ARCHIVE="$T/mod.tar.gz"
    tar -czf "$ARCHIVE" -C "$d" fsde-main
}

# run_fsde <аргументы...>; результат: RC, OUT, ERR
run_fsde() {
    HOME="$HOME_DIR" TMPDIR="$TMP_DIR" FSDE_ARCHIVE_URL="file://$ARCHIVE" \
        bash "$FSDE" "$@" >"$T/out" 2>"$T/err"
    RC=$?
    OUT=$(<"$T/out"); ERR=$(<"$T/err")
}

# run_ok — run_fsde с проверкой кода выхода 0
run_ok() {
    run_fsde "$@"
    check "код 0 ($*)" eq "$RC" 0
}

snapshot() { # переносимо (Linux/macOS): пути + цели симлинков
    (cd "$HOME_DIR" && { find . -mindepth 1 | sort; find . -type l -exec readlink {} \; | sort; })
}

check() { # check <описание> <команда-условие...>
    local desc="$1"; shift
    if ! "$@"; then
        printf '    ✗ %s\n' "$desc"
        TEST_OK=0
    fi
}

is_dir() { [[ -d "$1" ]]; }
no_path() { [[ ! -e "$1" && ! -L "$1" ]]; }
is_link() { [[ -L "$1" ]]; }
file_has() { grep -qF -- "$2" "$1"; }
same_file() { cmp -s "$1" "$2"; }
eq() { [[ "$1" == "$2" ]]; }
ne() { [[ "$1" != "$2" ]]; }
has_text() { [[ "$1" == *"$2"* ]]; }
tmp_empty() { [[ -z "$(ls -A "$TMP_DIR")" ]]; }

run_test() {
    local name="$1"
    TEST_OK=1
    printf '• %s\n' "$name"
    "$name"
    if [[ $TEST_OK == 1 ]]; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); FAILED_NAMES="$FAILED_NAMES
  $name"; fi
}

assert_all_skills() { # assert_all_skills <каталог>
    local s
    for s in $SKILLS; do
        check "скилл $s установлен в $1" is_dir "$1/$s"
        check "$s/SKILL.md на месте" test -f "$1/$s/SKILL.md"
    done
}

# --- install: цели -----------------------------------------------------------

test_install_bb_ставит_все_скиллы_в_bb_skills() {
    new_env
    run_ok install bb
    assert_all_skills "$HOME_DIR/.bb/skills"
    check "codex не тронут" no_path "$HOME_DIR/.agents"
}

test_install_codex_ставит_все_скиллы_в_agents_skills() {
    new_env
    run_ok install codex
    assert_all_skills "$HOME_DIR/.agents/skills"
    check "bb не тронут" no_path "$HOME_DIR/.bb"
}

test_install_две_цели_за_один_вызов() {
    new_env
    run_ok install bb codex
    assert_all_skills "$HOME_DIR/.bb/skills"
    assert_all_skills "$HOME_DIR/.agents/skills"
}

test_установленный_скилл_совпадает_с_архивом() {
    new_env
    run_ok install bb
    check "содержимое идентично" diff -r "$ROOT/skills/fsde-dev-workflow" "$HOME_DIR/.bb/skills/fsde-dev-workflow" >/dev/null
}

# --- install: обновление -----------------------------------------------------

test_повторный_install_заменяет_папку_скилла_целиком() {
    new_env
    run_ok install bb
    local sk="$HOME_DIR/.bb/skills/fsde-write-checks"
    echo stale > "$sk/stale.txt"
    mkdir -p "$sk/old-dir"; echo x > "$sk/old-dir/f"
    echo "локальная правка" >> "$sk/SKILL.md"
    run_ok install bb
    check "лишний файл исчез" no_path "$sk/stale.txt"
    check "лишняя папка исчезла" no_path "$sk/old-dir"
    check "SKILL.md восстановлен" same_file "$ROOT/skills/fsde-write-checks/SKILL.md" "$sk/SKILL.md"
}

test_файл_удалённый_из_архива_исчезает_после_обновления() {
    new_env
    mod_archive 'echo extra > skills/fsde-run-spike/extra.md'
    run_ok install bb
    check "extra.md появился" test -f "$HOME_DIR/.bb/skills/fsde-run-spike/extra.md"
    mod_archive 'true'
    run_ok install bb
    check "extra.md исчез после обновления" no_path "$HOME_DIR/.bb/skills/fsde-run-spike/extra.md"
}

test_fsde_папки_которых_нет_в_архиве_удаляются() {
    new_env
    mkdir -p "$HOME_DIR/.bb/skills/fsde-obsolete" "$HOME_DIR/.agents/skills/fsde-obsolete"
    echo x > "$HOME_DIR/.bb/skills/fsde-obsolete/SKILL.md"
    echo x > "$HOME_DIR/.agents/skills/fsde-obsolete/SKILL.md"
    run_ok install bb codex
    check "bb: устаревший удалён" no_path "$HOME_DIR/.bb/skills/fsde-obsolete"
    check "codex: устаревший удалён" no_path "$HOME_DIR/.agents/skills/fsde-obsolete"
}

test_чужие_скиллы_не_трогаются_при_install() {
    new_env
    mkdir -p "$HOME_DIR/.bb/skills/my-skill" "$HOME_DIR/.bb/skills/xfsde-like"
    echo mine > "$HOME_DIR/.bb/skills/my-skill/SKILL.md"
    echo mine > "$HOME_DIR/.bb/skills/xfsde-like/SKILL.md"
    run_ok install bb
    run_ok install bb
    check "my-skill цел" file_has "$HOME_DIR/.bb/skills/my-skill/SKILL.md" mine
    check "xfsde-like цел" file_has "$HOME_DIR/.bb/skills/xfsde-like/SKILL.md" mine
}

# --- симлинки ----------------------------------------------------------------

test_симлинк_на_месте_скилла_из_архива_не_трогается_при_install() {
    new_env
    mkdir -p "$T/dev/fsde-write-checks" "$HOME_DIR/.bb/skills"
    echo dev > "$T/dev/fsde-write-checks/mine.txt"
    ln -s "$T/dev/fsde-write-checks" "$HOME_DIR/.bb/skills/fsde-write-checks"
    run_ok install bb
    check "симлинк остался" is_link "$HOME_DIR/.bb/skills/fsde-write-checks"
    check "цель симлинка не изменена" test -f "$T/dev/fsde-write-checks/mine.txt"
    check "цель симлинка не получила файлов архива" no_path "$T/dev/fsde-write-checks/SKILL.md"
    check "предупреждение выведено" has_text "$ERR$OUT" "fsde-write-checks"
    check "остальные скиллы установлены" is_dir "$HOME_DIR/.bb/skills/fsde-run-spike"
}

test_симлинк_на_месте_fsde_которого_нет_в_архиве_не_удаляется_при_install() {
    new_env
    mkdir -p "$T/dev/x" "$HOME_DIR/.bb/skills"
    ln -s "$T/dev/x" "$HOME_DIR/.bb/skills/fsde-private"
    run_ok install bb
    check "симлинк остался" is_link "$HOME_DIR/.bb/skills/fsde-private"
    check "цель цела" is_dir "$T/dev/x"
    check "предупреждение выведено" has_text "$ERR$OUT" "fsde-private"
}

test_битый_симлинк_не_трогается_при_install() {
    new_env
    mkdir -p "$HOME_DIR/.bb/skills"
    ln -s "$T/нет-такого" "$HOME_DIR/.bb/skills/fsde-run-spike"
    run_ok install bb
    check "симлинк остался" is_link "$HOME_DIR/.bb/skills/fsde-run-spike"
}

test_симлинк_не_трогается_при_uninstall() {
    new_env
    mkdir -p "$T/dev/s" "$HOME_DIR/.bb/skills"
    echo keep > "$T/dev/s/f"
    ln -s "$T/dev/s" "$HOME_DIR/.bb/skills/fsde-write-checks"
    run_ok uninstall bb
    check "симлинк остался" is_link "$HOME_DIR/.bb/skills/fsde-write-checks"
    check "цель цела" file_has "$T/dev/s/f" keep
    check "предупреждение выведено" has_text "$ERR$OUT" "fsde-write-checks"
}

# --- конфиг ------------------------------------------------------------------

test_install_создаёт_конфиг_из_шаблона() {
    new_env
    run_ok install bb
    check "конфиг совпадает с шаблоном" same_file "$CONFIG_TEMPLATE" "$HOME_DIR/.config/fsde/dev-workflow.yaml"
}

test_install_создаёт_конфиг_для_цели_codex() {
    new_env
    run_ok install codex
    check "конфиг совпадает с шаблоном" same_file "$CONFIG_TEMPLATE" "$HOME_DIR/.config/fsde/dev-workflow.yaml"
}

test_существующий_конфиг_не_меняется() {
    new_env
    mkdir -p "$HOME_DIR/.config/fsde"
    echo "мои: настройки" > "$HOME_DIR/.config/fsde/dev-workflow.yaml"
    run_ok install bb
    run_ok install bb codex
    check "конфиг сохранён" eq "$(<"$HOME_DIR/.config/fsde/dev-workflow.yaml")" "мои: настройки"
}

test_пустой_существующий_конфиг_не_перезаписывается() {
    new_env
    mkdir -p "$HOME_DIR/.config/fsde"
    : > "$HOME_DIR/.config/fsde/dev-workflow.yaml"
    run_ok install bb
    check "конфиг по-прежнему пуст" test ! -s "$HOME_DIR/.config/fsde/dev-workflow.yaml"
}

# --- uninstall ---------------------------------------------------------------

test_uninstall_удаляет_fsde_скиллы_и_не_трогает_чужие() {
    new_env
    run_ok install bb codex
    mkdir -p "$HOME_DIR/.bb/skills/my-skill" "$HOME_DIR/.agents/skills/my-skill"
    echo mine > "$HOME_DIR/.bb/skills/my-skill/SKILL.md"
    echo mine > "$HOME_DIR/.agents/skills/my-skill/SKILL.md"
    run_ok uninstall bb codex
    local s
    for s in $SKILLS; do
        check "bb: $s удалён" no_path "$HOME_DIR/.bb/skills/$s"
        check "codex: $s удалён" no_path "$HOME_DIR/.agents/skills/$s"
    done
    check "bb: чужой цел" file_has "$HOME_DIR/.bb/skills/my-skill/SKILL.md" mine
    check "codex: чужой цел" file_has "$HOME_DIR/.agents/skills/my-skill/SKILL.md" mine
}

test_uninstall_одной_цели_не_трогает_другую() {
    new_env
    run_ok install bb codex
    run_ok uninstall bb
    check "bb пуст" no_path "$HOME_DIR/.bb/skills/fsde-run-spike"
    check "codex цел" is_dir "$HOME_DIR/.agents/skills/fsde-run-spike"
}

test_uninstall_удаляет_fsde_папки_которых_нет_в_архиве() {
    new_env
    mkdir -p "$HOME_DIR/.bb/skills/fsde-obsolete"
    run_ok uninstall bb
    check "устаревший удалён" no_path "$HOME_DIR/.bb/skills/fsde-obsolete"
}

test_uninstall_сохраняет_конфиг_и_печатает_путь() {
    new_env
    run_ok install bb
    echo "мои" > "$HOME_DIR/.config/fsde/dev-workflow.yaml"
    run_ok uninstall bb
    check "конфиг на месте" file_has "$HOME_DIR/.config/fsde/dev-workflow.yaml" "мои"
    check "путь к конфигу напечатан" has_text "$OUT$ERR" "$HOME_DIR/.config/fsde/dev-workflow.yaml"
}

test_uninstall_не_требует_сети_и_не_создаёт_конфиг() {
    new_env
    ARCHIVE="$T/не-существует.tar.gz"
    run_ok uninstall bb
    check "конфиг не создан" no_path "$HOME_DIR/.config"
    check "временная папка не оставлена" tmp_empty
}

# --- usage и ошибки ----------------------------------------------------------

assert_usage_without_changes() { # после run_fsde; сравнивает с состоянием до
    check "ненулевой код" ne "$RC" 0
    check "выведен текст usage" has_text "$ERR" "Использование: fsde {install|uninstall} <bb|codex>"
    check "ФС не изменилась" eq "$(snapshot)" "$BEFORE"
    check "временная папка не оставлена" tmp_empty
}

prepare_installed() {
    new_env
    run_ok install bb
    mkdir -p "$HOME_DIR/.bb/skills/fsde-obsolete"
    BEFORE=$(snapshot)
}

test_без_аргументов_usage_и_ненулевой_код() {
    prepare_installed
    run_fsde
    assert_usage_without_changes
}

test_неизвестная_команда_usage_и_ненулевой_код() {
    prepare_installed
    run_fsde frobnicate bb
    assert_usage_without_changes
}

test_неизвестная_цель_при_install_usage_и_нет_изменений() {
    prepare_installed
    run_fsde install vim
    assert_usage_without_changes
}

test_неизвестная_цель_при_uninstall_usage_и_нет_изменений() {
    prepare_installed
    run_fsde uninstall vim
    assert_usage_without_changes
}

test_неизвестная_цель_после_валидной_не_приводит_к_частичным_изменениям() {
    prepare_installed
    run_fsde uninstall bb vim
    assert_usage_without_changes
    new_env
    BEFORE=$(snapshot)
    run_fsde install bb vim
    assert_usage_without_changes
}

test_команда_без_целей_usage_и_нет_изменений() {
    prepare_installed
    run_fsde install
    assert_usage_without_changes
    run_fsde uninstall
    assert_usage_without_changes
}

# --- временная папка и ошибки загрузки ---------------------------------------

test_временная_папка_удаляется_после_успешного_install() {
    new_env
    run_ok install bb
    check "TMPDIR пуст" tmp_empty
}

test_ошибка_загрузки_даёт_ненулевой_код_без_изменений_и_без_мусора() {
    new_env
    ARCHIVE="$T/не-существует.tar.gz"
    run_fsde install bb codex
    check "ненулевой код" ne "$RC" 0
    check "ФС не изменилась" eq "$(snapshot)" ""
    check "TMPDIR пуст" tmp_empty
}

test_ошибка_загрузки_не_ломает_уже_установленное() {
    new_env
    run_ok install bb
    BEFORE=$(snapshot)
    ARCHIVE="$T/не-существует.tar.gz"
    run_fsde install bb
    check "ненулевой код" ne "$RC" 0
    check "ФС не изменилась" eq "$(snapshot)" "$BEFORE"
    check "TMPDIR пуст" tmp_empty
}

test_битый_архив_даёт_ненулевой_код_и_чистит_tmp() {
    new_env
    echo "не архив" > "$T/bad.tar.gz"
    ARCHIVE="$T/bad.tar.gz"
    run_fsde install bb
    check "ненулевой код" ne "$RC" 0
    check "ФС не изменилась" eq "$(snapshot)" ""
    check "TMPDIR пуст" tmp_empty
}

# --- новое правило: любая запись fsde-* кроме симлинка — наша ----------------

test_обычный_файл_на_месте_скилла_заменяется_каталогом_при_install() {
    new_env
    mkdir -p "$HOME_DIR/.bb/skills"
    echo junk > "$HOME_DIR/.bb/skills/fsde-run-spike"
    run_ok install bb
    check "на месте файла каталог" is_dir "$HOME_DIR/.bb/skills/fsde-run-spike"
    check "SKILL.md на месте" test -f "$HOME_DIR/.bb/skills/fsde-run-spike/SKILL.md"
}

test_устаревший_обычный_файл_fsde_удаляется_при_install() {
    new_env
    mkdir -p "$HOME_DIR/.bb/skills"
    echo junk > "$HOME_DIR/.bb/skills/fsde-obsolete"
    run_ok install bb
    check "файл удалён" no_path "$HOME_DIR/.bb/skills/fsde-obsolete"
}

test_устаревший_обычный_файл_fsde_удаляется_при_uninstall() {
    new_env
    mkdir -p "$HOME_DIR/.bb/skills"
    echo junk > "$HOME_DIR/.bb/skills/fsde-obsolete"
    echo mine > "$HOME_DIR/.bb/skills/other-file"
    run_ok uninstall bb
    check "файл удалён" no_path "$HOME_DIR/.bb/skills/fsde-obsolete"
    check "чужой файл цел" file_has "$HOME_DIR/.bb/skills/other-file" mine
}

# --- HOME --------------------------------------------------------------------

assert_home_error() {
    check "ненулевой код" ne "$RC" 0
    check "понятная ошибка про HOME" has_text "$ERR" "Укажите HOME"
    check "ФС не изменилась" eq "$(snapshot)" ""
    check "TMPDIR пуст" tmp_empty
}

test_незаданный_HOME_при_install_даёт_ошибку_без_изменений() {
    new_env
    env -u HOME TMPDIR="$TMP_DIR" FSDE_ARCHIVE_URL="file://$ARCHIVE" bash "$FSDE" install bb >"$T/out" 2>"$T/err"
    RC=$?; ERR=$(<"$T/err")
    assert_home_error
}

test_незаданный_HOME_при_uninstall_даёт_ошибку_без_изменений() {
    new_env
    env -u HOME TMPDIR="$TMP_DIR" bash "$FSDE" uninstall codex >"$T/out" 2>"$T/err"
    RC=$?; ERR=$(<"$T/err")
    assert_home_error
}

# --- способы запуска и пути ---------------------------------------------------

test_запуск_через_pipe() {
    new_env
    HOME="$HOME_DIR" TMPDIR="$TMP_DIR" FSDE_ARCHIVE_URL="file://$ARCHIVE" \
        bash -s -- install bb < "$FSDE" >"$T/out" 2>"$T/err"
    RC=$?
    check "код 0" eq "$RC" 0
    assert_all_skills "$HOME_DIR/.bb/skills"
    check "конфиг создан" same_file "$CONFIG_TEMPLATE" "$HOME_DIR/.config/fsde/dev-workflow.yaml"
    check "TMPDIR пуст" tmp_empty
}

test_запуск_через_pipe_uninstall() {
    new_env
    run_ok install bb
    HOME="$HOME_DIR" TMPDIR="$TMP_DIR" bash -s -- uninstall bb < "$FSDE" >"$T/out" 2>"$T/err"
    check "код 0" eq "$?" 0
    check "скиллы удалены" no_path "$HOME_DIR/.bb/skills/fsde-run-spike"
}

test_прямой_запуск_исполняемого_файла() {
    new_env
    check "файл исполняемый" test -x "$FSDE"
    check "shebang на bash" eq "$(head -n1 "$FSDE")" "#!/usr/bin/env bash"
    HOME="$HOME_DIR" TMPDIR="$TMP_DIR" FSDE_ARCHIVE_URL="file://$ARCHIVE" \
        "$FSDE" install codex >"$T/out" 2>"$T/err"
    check "код 0" eq "$?" 0
    assert_all_skills "$HOME_DIR/.agents/skills"
}

test_HOME_с_пробелами() {
    new_env
    HOME_DIR="$T/home with  spaces"
    mkdir -p "$HOME_DIR"
    run_ok install bb codex
    assert_all_skills "$HOME_DIR/.bb/skills"
    assert_all_skills "$HOME_DIR/.agents/skills"
    check "конфиг создан" same_file "$CONFIG_TEMPLATE" "$HOME_DIR/.config/fsde/dev-workflow.yaml"
    run_ok uninstall bb codex
    check "скиллы удалены" no_path "$HOME_DIR/.bb/skills/fsde-run-spike"
    check "путь к конфигу в выводе" has_text "$OUT" "$HOME_DIR/.config/fsde/dev-workflow.yaml"
}

# --- запуск ------------------------------------------------------------------

for t in $(declare -F | awk '{print $3}' | grep '^test_'); do
    run_test "$t"
done

printf '\nПройдено: %d, упало: %d\n' "$PASS" "$FAIL"
if [[ $FAIL -gt 0 ]]; then
    printf 'Упавшие:%s\n' "$FAILED_NAMES"
    exit 1
fi
