; Renames that would change what the program means
rn_print:	ret
	MODULE rn
rn_show:	ret
rn_fn:	call rn_print
	ENDMODULE
rn_val:	dw 1
	ld hl,rn_val
