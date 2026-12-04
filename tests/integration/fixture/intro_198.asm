const neg
    jr c,const
    jr c,const
    include "intro_shared.inc"
    jr shared_entry
    call start  ; Only main.asm defines this name
