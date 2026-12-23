op_func:	ret
	DEFINE OP_CALL call op_func
	DEFINE OP_INNER call op_inner
	OP_CALL
	call op_func
	MODULE op_mod
op_inner:	ret
	OP_INNER
	ENDMODULE
