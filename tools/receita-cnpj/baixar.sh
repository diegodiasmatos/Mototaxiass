#!/bin/bash
D=$1; W="https://arquivos.receitafederal.gov.br/public.php/webdav/2026-11"
get() { # $1=nome
  local f=$1
  curl -s --retry 8 --retry-delay 5 -C - --max-time 7000 -u "YggdBLfdninEJX9:" "$W/$f.zip" -o $D/v2/$f.zip
  if unzip -tq $D/v2/$f.zip > /dev/null 2>&1; then echo "ok $f $(stat -c %s $D/v2/$f.zip) $(date +%T)" >> $D/v2/log; else echo "CORROMPIDO $f $(date +%T)" >> $D/v2/log; fi
}
for i in 0 1 2 3 4 5 6 7 8 9; do get Estabelecimentos$i & done
for i in 0 1 2 3 4 5 6 7 8 9; do get Empresas$i & done
wait; echo TUDO >> $D/v2/log
