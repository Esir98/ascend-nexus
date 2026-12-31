exec 2>/dev/null
mapfile -t ids < <(timeout 4 npu-smi info -m | awk '$1~/^[0-9]+$/ && $4~/^[0-9]+$/ && $5~/^(Ascend|910|310|950)/ && !seen[$4]++ {print $4}' | head -32)
(( ${#ids[@]} )) || exit 1
printf '::POD\n'
timeout 4 npu-smi info -t spod-info -i "${ids[0]}"
timeout 4 npu-smi info -t topo
printf '\n::CONFIG\n'
if command -v jq >/dev/null; then
    jq -c '{rank_list:[.rank_list[]|{device_id,local_id,level_list:[.level_list[]|{net_type,rank_addr_list:[.rank_addr_list[]|{addr_type,ports,plane_id,addr}]}]}]}' /etc/hccl_rootinfo.json
else
    head -c 1048576 /etc/hccl_rootinfo.json
fi
if command -v hccn_tool >/dev/null; then help=$(timeout 2 hccn_tool -h 2>&1); fi
for id in "${ids[@]}"; do
    printf '\n::CARD %s\n' "$id"
    command -v hccn_tool >/dev/null || continue
    ports=$(timeout 4 hccn_tool -g -dev_info -i "$id")
    printf '%s\n' "$ports"
    if [[ $ports =~ (bond[0-9]+) ]]; then
        bond=${BASH_REMATCH[1]}
        if [[ $ports =~ ETH[[:space:]]*\|[[:space:]]*UP ]]; then
            timeout 4 hccn_tool -g -lldp -i "$id" -d "$bond"
        fi
    elif [[ $ports != *"UB"* ]] && grep -Eq 'hccn_tool[[:space:]]+-i[[:space:]]+[[:alnum:]_]+[[:space:]]+-link\b' <<< "$help";then
        state=$(timeout 1 hccn_tool -i "$id" -link -g | awk -F: 'tolower($1)~/^[[:space:]]*link status[[:space:]]*$/{gsub(/[[:space:]]/,"",$2);print toupper($2);exit}')
        [[ $state == UP || $state == DOWN ]] && printf '\n::ROCE %s\n' "$state"
    fi
done
exit 0
