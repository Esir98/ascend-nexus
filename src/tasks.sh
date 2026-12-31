# Send only mount records and allowlisted task fields, never argv or the environment.
exec 2>/dev/null
awk '$3=="nfs" || $3=="nfs4" {
  n=split($4,opt,","); a=""; v=$3; m="rw"
  for(i=1;i<=n;i++){
    if(opt[i]~/^addr=/) a=substr(opt[i],6)
    if(opt[i]~/^vers=/) v=substr(opt[i],6)
    if(opt[i]=="ro") m="ro"
  }
  if(!index($1,"@")) printf "M\t%s\t%s\t%s\t%s\t%s\n",$1,$2,a,v,m
}' /proc/self/mounts
awk '/^\// {print "E\t"$1}' /proc/fs/nfsd/exports
declare -A containers using
for pid in $active; do using[$pid]=1; done
if listing=$(timeout 2 docker --host unix:///var/run/docker.sock ps --no-trunc --filter status=running --last 129 --format '{{.ID}} {{.Names}}'); then
    complete=1
    while read -r id name; do
        [[ $id =~ ^[a-f0-9]{64}$ && $name =~ ^[[:alnum:]_.-]+$ ]] || continue
        if (( ${#containers[@]} >= 128 )); then complete=; break; fi
        containers[$id]=$name
        printf 'C\t%s\n' "$name"
    done <<< "$listing"
fi

# Optional, pre-listener only. Never open a log by name. Reject streams,
# foreign owners and nonlocal mounts before opening and recheck the inode.
startup_phase(){
    timeout 0.25 perl -T -MFcntl=:DEFAULT,:mode,O_NOATIME - "$1" <<'PERL'
use strict;
my ($pid) = $ARGV[0] =~ /^([0-9]+)$/ or exit;
my $dir = "/proc/$pid";
open my $status, "<", "$dir/status" or exit;
my ($uid) = map { /^Uid:\s+\d+\s+(\d+)/ } <$status>;
exit unless defined $uid && $uid == $>;
open my $mounts, "<", "$dir/mountinfo" or exit;
my (%local, %seen);
while (<$mounts>) {
    $local{$1} = 1 if /^(\d+) .* - (?:ext[234]|btrfs|xfs|f2fs|tmpfs|overlay) /;
}
my ($phase, $latest) = ("", 0);
for my $fd (1, 2) {
    my $src = "$dir/fd/$fd";
    my $link = readlink $src;
    next unless defined $link && $link =~ m{^/[^\r\n]*\.(?:log|out)\z}i;
    open my $info, "<", "$dir/fdinfo/$fd" or next;
    my %meta;
    while (<$info>) { $meta{$1} = $2 if /^(flags|mnt_id|pos):\s+(\d+)/ }
    next unless $local{$meta{mnt_id}} && $meta{pos} && defined $meta{flags};
    my $access = oct($meta{flags}) & O_ACCMODE;
    next unless $access == O_WRONLY || $access == O_RDWR;
    my @st = stat $src;
    next unless @st && S_ISREG($st[2]) && $st[4] == $> && $st[3] == 1 && $st[7] > 0;
    next if $seen{"$st[0]:$st[1]"}++ || $st[9] < $latest || abs(time - $st[9]) > 90;
    sysopen my $f, $src, O_RDONLY | O_NONBLOCK | O_NOCTTY | O_NOATIME or next;
    my @same = stat $f;
    next unless @same && $same[0] == $st[0] && $same[1] == $st[1];
    my $limit = $st[7] > 16384 ? 16384 : $st[7];
    seek $f, $st[7] - $limit, 0 or next;
    sysread($f, my $buf, $limit) or next;
    for (split /[\r\n]+/, $buf) {
        if (/starting to load model|loading (?:model weights|safetensors|checkpoint|weight shards)/i) {
            $phase = /100%/ ? "starting" : "loading";
        } elsif (/capturing .*graphs?|graph capture in progress|compiling (?:the )?(?:model|graph)|warming up|running (?:a )?(?:warmup|profile run)|profiling .*memory/i) {
            $phase = "warmup";
        } elsif (/initializing (?:a )?v\d+ llm engine|model loading took|loading weights took|graph capturing finished|starting vllm api/i) {
            $phase = "starting";
        } elsif (/application startup complete|traceback \(most recent call last\)|engine initialization failed/i) {
            $phase = "";
        } else { next }
        $latest = $st[9];
    }
}
print $phase;
PERL
}

# With multiple API workers the listener can belong to a direct child.
owns_listener(){
    local parent_pid=$1 row=$2 child key value
    [[ $row == *"pid=$parent_pid,"* ]] && return 0
    while [[ $row =~ \"VLLM::APIServer\",pid=([0-9]+), ]]; do
        child=${BASH_REMATCH[1]}
        row=${row#*"pid=$child,"}
        while read -r key value _; do
            [[ $key == PPid: ]] || continue
            [[ $value == "$parent_pid" ]] && return 0
            break
        done < "/proc/$child/status"
    done
    return 1
}

listeners_ok=''
if listeners=$(timeout 1 ss -H -lntp4); then listeners_ok=1; fi
scrapes=0
# Only a socket owned by this vLLM service on the monitored host is eligible.
service_metrics(){
    local pid=$1 port=$2 addr row phase bound='' metrics
    [[ $listeners_ok && $port =~ ^[0-9]{1,5}$ ]] || return
    while read -r _ _ _ addr _ row; do
        [[ $addr == *":$port" ]] || continue
        bound=1
        owns_listener "$pid" "$row" || continue
        printf 'H\t%s\tlistening\n' "$pid"
        (( scrapes < 12 )) || return
        addr=${addr%:*}
        case "$addr" in
          0.0.0.0|127.0.0.1) addr=127.0.0.1;;
          "$server_ip") ;;
          *) continue;;
        esac
        ((scrapes++))
        metrics=$(set -o pipefail; curl -q --noproxy '*' -fsS --max-time 0.45 --max-filesize 2097152 "http://$addr:$port/metrics" |
          awk -v pid="$pid" '/^vllm:/ {
            key=$0; sub(/[ {].*/,"",key); sub(/^vllm:/,"",key)
            if(key !~ /^(num_requests_running|num_requests_waiting|kv_cache_usage_perc|generation_tokens_total|prompt_tokens_total|mooncake_bytes_transferred_sum|mooncake_num_failed_transfers_total|time_to_first_token_seconds_(sum|count)|request_time_per_output_token_seconds_(sum|count))$/)next
            if($NF~/^([0-9]+([.][0-9]*)?|[.][0-9]+)([Ee][-+]?[0-9]+)?$/){sum[key]+=$NF;n[key]++}
          } END {for(k in sum) printf "V\t%s\t%s\t%.15g\n",pid,k,k=="kv_cache_usage_perc"?sum[k]/n[k]:sum[k]}') || return
        [[ $metrics ]] && printf '%s\n' "$metrics"
        return
    done <<< "$listeners"
    if [[ ! $bound && /proc/$pid/ns/net -ef /proc/self/ns/net ]] && (( scrapes < 12 )); then
        ((scrapes++))
        phase=$(startup_phase "$pid") || return
        case $phase in
            loading|warmup|starting) printf 'H\t%s\t%s\n' "$pid" "$phase";;
        esac
    fi
}
inspect_task(){
    local pid=$1 comm=$2 dir=/proc/$1 entry role tool model='' port='' priority=unknown
    local a flag opt next grp scope=unknown name='' i=0 config='' target='' stage='' connector='' local_d=''
    local -a args
    [[ ${using[$pid]} || $comm =~ ^(python[0-9.tdm]*|pypy[0-9.]*|vllm|ais_?bench|api_server.py|benchmark_servi|.*proxy.*)$ ]] || return
    [[ -r $dir/cmdline ]] || return
    mapfile -d '' -n 512 -t args < "$dir/cmdline" || return
    entry=${args[0]##*/}
    [[ $entry ]] || return
    if [[ $entry =~ ^(python|pypy)[0-9.tdm]*$ ]]; then
        i=1
        while [[ ${args[i]} == -* ]]; do
            flag=${args[i++]}
            case "$flag" in
                -m|--) break;;
                -W|-X) ((i++));;
                -c|-) return;;
            esac
        done
        entry=${args[i]##*/}
    fi
    ((i++))
    next=${args[i]}
    case "$entry" in
        vllm|vllm.entrypoints.cli.main)
            if [[ $next == serve ]]; then role=service; tool=vLLM; model=${args[i+1]};
            elif [[ $next == bench && ${args[i+1]} =~ ^(serve|throughput|latency)$ ]]; then role=bench; tool='vLLM Bench'; fi;;
        vllm.entrypoints.openai.api_server|vllm.entrypoints.api_server) role=service; tool=vLLM;;
        api_server.py) if [[ ${args[i-1]} == */vllm/entrypoints/* ]]; then role=service; tool=vLLM; fi;;
        vllm.benchmarks.serve|vllm.benchmarks.latency|vllm.benchmarks.throughput) role=bench; tool='vLLM Bench';;
        benchmark_serving.py) role=bench;tool=benchmark_serving.py;;
        aisbench|ais_bench|aisbench.py|ais_bench.py|ais_bench.benchmark.cli.main|ais_bench.infer|ais_bench.benchmark) role=bench;tool=AISBench;;
        main.py) if [[ ${args[i-1]} == */ais_bench/benchmark/cli/main.py ]]; then role=bench;tool=AISBench;fi;;
        disagg_proxy*.py|*prefill*proxy*.py|*pd_proxy*.py|vllm-router|vllm_router|moon_cake_proxy.py|proxy_server.py|proxy.py)
            if [[ $entry != proxy*.py || " ${args[*]} " == *prefill* || " ${args[*]} " == *decode* ]];then role=proxy;tool=Proxy;fi;;
    esac
    if [[ ! $role ]]; then
        [[ ${using[$pid]} ]] || return
        role=other;tool=NPU
        if [[ $entry =~ ^[[:alnum:]_.+-]{1,48}\.py$ ]]; then tool=$entry
        elif [[ $comm =~ ^[[:alnum:]:_.+-]+$ ]]; then tool=$comm;fi
        [[ $entry == bench.py || $entry == perf_test.py || $entry == benchmark.py ]] && role=candidate
    else
        for ((;i<${#args[@]};i++)); do
            a=${args[i]}
            case "$a" in
                --help|-h|--dry-run|--version) return;;
                --model|--model-path|--models) model=${args[i+1]};;
                --model=*|--model-path=*|--models=*) model=${a#*=};;
                --port) port=${args[i+1]};;
                --port=*) port=${a#*=};;
                --kv-transfer-config) config=${args[i+1]};;
                --kv-transfer-config=*) config=${a#*=};;
                --base-url|--endpoint|--server-url) target=${args[i+1]};;
                --base-url=*|--endpoint=*|--server-url=*) target=${a#*=};;
            esac
        done
    fi
    [[ $model == -* || $model == *[?@:=#]* ]] && model=''
    model=${model%/}; model=${model##*/}
    [[ $model =~ ^[[:alnum:]_][[:alnum:]_.+-]{0,95}$ ]] || model=''
    [[ $port =~ ^[0-9]{1,5}$ ]] || port=''
    if [[ $role == service && -r $dir/environ ]]; then
        priority=unset
        while IFS= read -r -d '' opt; do
            if [[ $opt == ASCEND_GLOBAL_RESOURCE_CONFIG=* ]]; then
                priority=$(jq -er 'if type!="object" then "unknown" elif has("comm_resource_config.link_priority") then .["comm_resource_config.link_priority"] else "unset" end' <<<"${opt#*=}")
                [[ $priority == PEER2PEER || $priority == CLOS || $priority == unset ]] || priority=unknown
                break
            fi
        done < "$dir/environ" || priority=unknown
    fi
    grp=$(<"$dir/cgroup")
    if [[ $grp =~ /(docker-)?([a-f0-9]{64})(\.scope)?(/|$) ]]; then
        name=${containers[${BASH_REMATCH[2]}]}
        [[ $name ]] && scope=docker
    elif [[ $complete && $grp && ! $grp =~ docker|kubepods|libpod|containerd|lxc|[a-f0-9]{32} && $dir/ns/mnt -ef /proc/self/ns/mnt ]]; then
        scope=host
    fi
    printf 'P\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$pid" "$scope" "$name" "$role" "$tool" "$model" "$port" "$priority"
    if [[ ${using[$pid]} && $parent =~ ^[0-9]+$ ]]; then printf 'A\t%s\t%s\n' "$pid" "$parent"; fi
    if [[ $role == service ]];then
        if [[ $config && ${#config} -lt 16384 ]];then
            read -r stage connector local_d < <(jq -r '[.kv_role//"-",.kv_connector//"-",(.kv_connector_extra_config.local_decode_benchmark==true)]|@tsv' <<<"$config")
            [[ $stage =~ ^kv_(producer|consumer|both)$ ]] || stage=''
            [[ $connector =~ ^[[:alnum:]_.-]{1,80}$ ]] || connector=''
            [[ $local_d == true ]] && stage=virtual_decode
        fi
        service_metrics "$pid" "${port:-8000}"
    fi
    if [[ $role == bench && $target =~ ^https?://([0-9]{1,3}(\.[0-9]{1,3}){3}:[0-9]{1,5})(/|$) ]];then target=${BASH_REMATCH[1]};else target='';fi
    if [[ $role == service || $role == bench ]];then
        printf 'K\t%s\t%s\t%s\t%s\n' "$pid" "$stage" "$connector" "$target"
    fi
}
while read -r pid parent comm; do
    [[ $pid =~ ^[0-9]+$ ]] && inspect_task "$pid" "$comm"
done < <(ps -e -o pid=,ppid=,comm=)
[[ $complete ]] && printf 'OK\n'
# Bounded metadata sampling only. No file content, arbitrary paths or command lines.
mapfile -t shares < <(awk '$3~/^nfs4?$/ && $2~/^\/[a-zA-Z0-9_.+/-]+$/ {print $2}' /proc/self/mounts | head -12)
if (( ${#shares[@]} )); then
    names=()
    for mount in "${shares[@]}";do
        (( ${#names[@]} )) && names+=(-o)
        names+=(-lname "$mount/*")
    done
    declare -A sampled
    while IFS=$'\t' read -r fd file; do
        [[ $fd =~ ^/proc/([0-9]+)/fd/([0-9]+)$ ]] || continue
        pid=${BASH_REMATCH[1]}; num=${BASH_REMATCH[2]};base=${file##*/}
        [[ $base =~ ^[[:alnum:]_.+-]{1,120}\.(safetensors|gguf|pt|pth|ckpt|bin|jsonl|parquet|csv|log|npy|npz)$ ]] || continue
        [[ ! ${sampled[$pid:$base]} ]] || continue
        sampled[$pid:$base]=1
        read -r mnt pos < <(awk '$1=="mnt_id:"{m=$2}$1=="pos:"{p=$2} END{print m,p}' "/proc/$pid/fdinfo/$num")
        [[ $mnt =~ ^[0-9]+$ && $pos =~ ^[0-9]+$ ]] || continue
        source=$(awk -v id="$mnt" '$1==id {for(i=7;i<=NF;i++)if($i=="-"&&$(i+1)~/^nfs4?$/)print $(i+2)}' "/proc/$pid/mountinfo")
        [[ $source =~ ^[a-zA-Z0-9.-]+:/[[:alnum:]_./+-]+$ ]] || continue
        scope=unknown;name='';grp=$(<"/proc/$pid/cgroup")
        if [[ $grp =~ /(docker-)?([a-f0-9]{64})(\.scope)?(/|$) ]];then
            name=${containers[${BASH_REMATCH[2]}]};[[ $name ]] && scope=docker
        elif [[ $grp && ! $grp =~ docker|kubepods|libpod|containerd|lxc && /proc/$pid/ns/mnt -ef /proc/self/ns/mnt ]];then scope=host;fi
        printf 'F\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$pid" "$scope" "$name" "$source" "$base" "$num" "$pos"
        (( ${#sampled[@]} >= 24 )) && break
    done < <(timeout 1 find /proc/[0-9]*/fd -maxdepth 1 -type l \( "${names[@]}" \) -printf '%p\t%l\n' | head -128)
fi
exit 0

